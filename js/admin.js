
/* ==========================================
   TABLETAP - MULTI CAFE ADMIN DASHBOARD
   MASTER ADMIN + CAFE OWNER
   ========================================== */

const API_URL = "/api";

const PROFILE_KEY = "tabletap_cafe_profile";
const SESSION_KEY = "tabletap_node_session_v1";
let adminMenuCache = [];
const stockUpdates = new Set();
let adminOrdersCache = [];
let adminCafesCache = [];
let adminCategoriesCache = [];

let menuLoadedFromSheet = false;
let ordersLoadedFromSheet = false;

let currentSession = null;
let currentCafe = null;
let currentRole = null;


// ==========================================
// HELPERS
// ==========================================

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

function safeHttpImage(value) {
    try {
        const url = new URL(String(value || ""));
        return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
    } catch (_) { return ""; }
}

// Managed references stay in the cache; image bytes are fetched separately.
const adminImageLoader = TTImages.createLoader(
    () => ({cafeId:getCafeId(),token:getToken()}),
    (refs,context) => {
        if(!context.token || context.token!==getToken() || context.cafeId!==getCafeId()) return Promise.resolve({images:{}});
        return sendAdminGet({action:"cafeGetImages",token:context.token,refs});
    }
);
let logoPicker=null, itemPicker=null;

function getMenu() {
    return adminMenuCache;
}

function getOrders() {
    return adminOrdersCache;
}

function getToken() {
    return currentSession?.token || "";
}

function getCafeId() {
    return currentCafe?.cafeId || "";
}

// ==========================================
// API REQUESTS
// ==========================================


async function sendAdminRequest(payload) {

    if (
        !["127.0.0.1", "localhost"].includes(location.hostname) ||
        location.port !== "5001"
    ) {
        throw new Error(
            "Open http://127.0.0.1:5001/admin.html"
        );
    }

    const {
        action,
        token,
        cafeId,
        ...data
    } = payload;

    let path;
    let method;
    let body;

    switch (action) {

        case "loginMaster":

            path = "/auth/master/login";
            method = "POST";
            body = data;
            break;

        case "loginCafe":

    path = "/auth/cafe/login";
    method = "POST";
    body = data;
    break;

        case "masterGetDashboard":

            path = "/master/dashboard";
            method = "GET";
            break;

        case "masterGetCafes":

            path = "/master/cafes";
            method = "GET";
            break;

        case "masterCreateCafe":

            path = "/master/cafes";
            method = "POST";
            body = data;
            break;

        case "masterUpdateCafe":

            path = "/master/cafes/" +
                encodeURIComponent(cafeId);

            method = "PATCH";
            body = data;
            break;

        case "masterSetSubscription":

            path = "/master/cafes/" +
                encodeURIComponent(cafeId) +
                "/subscription";

            method = "PATCH";
            body = data;
            break;

        case "logout":

            return {
                ok: true
            };

        default:

    if (action.startsWith("cafe")) {

        path = "/cafe";
        method = "POST";

        body = {
            action,
            ...data
        };

        break;

    }

    throw new Error(
        "This feature is not migrated to Node.js yet."
    );
    }

    if (
    !["loginMaster", "loginCafe"].includes(action) &&
    !token
) {

    throw new Error(
        "Please login again."
    );

}

    const headers = {
        Accept: "application/json"
    };

    if (token) {

        headers.Authorization =
            "Bearer " + token;

    }

    if (body !== undefined) {

        headers["Content-Type"] =
            "application/json";

    }

    let response;

    try {

        response = await fetch(API_URL + path, {

            method,
            headers,
            cache: "no-store",

            ...(body !== undefined
                ? { body: JSON.stringify(body) }
                : {})

        });

    } catch (error) {

        throw new Error(
            "Node.js backend is unavailable."
        );

    }

    const result = await response.json()
        .catch(() => null);

    if (
        response.status === 401 &&
        token &&
        token === getToken()
    ) {

        sessionStorage.removeItem(SESSION_KEY);

        currentSession = null;
        currentRole = null;
        currentCafe = null;

        location.reload();

        throw new Error(
            "Please login again."
        );

    }

    if (!response.ok || !result?.ok) {

        throw new Error(
            result?.message ||
            result?.error ||
            "Server request failed."
        );

    }

    return result;

}


// Retain the existing helper name for compatibility with dashboard code.
// Private API reads use a JSON POST body, NEVER an authenticated URL.
async function sendAdminGet(params) {
    if (!params.token) throw new Error("Please login again.");
    return sendAdminRequest(params);
}

// ==========================================
// SESSION
// ==========================================

function handleExpiredCafeSession(message, requestToken) {
    if (!["cafe", "master"].includes(currentRole) || !requestToken || requestToken !== getToken()) return;
    if (!["Your login has expired. Please sign in again.",
        "Cafe Owner login required. Please login again.",
        "Master Admin login required. Please login again.",
        "This cafe account is inactive."].includes(String(message))) return;

    stopAutoOrderRefresh();
    closeOrderBill();
    clearSalesReport();
    sessionStorage.removeItem(SESSION_KEY);
    currentSession = null;
    currentCafe = null;
    currentRole = null;
    adminOrdersCache = [];
    adminMenuCache = [];
    adminCategoriesCache = [];
    adminCafesCache = [];
    location.reload();
}

function saveSession(session) {
    currentSession = session;
    currentRole = session.role;
    currentCafe = session.cafe || null;

    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function restoreSession() {
    try {
        const session = JSON.parse(
            sessionStorage.getItem(SESSION_KEY)
        );

        if (!session?.token || !session?.role) {
            return false;
        }

        currentSession = session;
        currentRole = session.role;
        currentCafe = session.cafe || null;

        return true;

    } catch (error) {
        return false;
    }
}

async function logout() {
    closeOrderBill();
    const token = getToken();

    try {
        if (token) {
            await sendAdminRequest({
                action: "logout",
                token: token
            });
        }
    } catch (error) {
        console.warn("Logout request:", error);
    }

    sessionStorage.removeItem(SESSION_KEY);

    currentSession = null;
    currentCafe = null;
    currentRole = null;

    adminMenuCache = [];
    adminOrdersCache = [];

    location.reload();
}


// ==========================================
// LOGIN SCREEN
// ==========================================

function createLoginScreen() {
    if (document.getElementById("tt-login-screen")) return;

    const login = document.createElement("div");

    login.id = "tt-login-screen";

    login.innerHTML = `
        

        <div class="tt-login-card">

            <div class="tt-login-logo">T</div>

            <h1>Welcome to TableTap</h1>

            <p>Sign in to manage your restaurant.</p>

            <div class="tt-login-switch">
                <button type="button"
                    class="active"
                    id="tt-cafe-tab"
                    onclick="switchLoginType('cafe')">
                    Cafe Owner
                </button>

                <button type="button"
                    id="tt-master-tab"
                    onclick="switchLoginType('master')">
                    Master Admin
                </button>
            </div>

            <form id="tt-login-form">

                <label>Username</label>

                <input
                    type="text"
                    id="tt-login-username"
                    placeholder="Enter username"
                    autocomplete="username"
                    required
                >

                <label>Password</label>

                <input
                    type="password"
                    id="tt-login-password"
                    placeholder="Enter password"
                    autocomplete="current-password"
                    required
                >

                <button class="tt-login-button" type="submit">
                    Login to Dashboard
                </button>

                <div id="tt-login-error" class="tt-login-error"></div>

            </form>
        </div>
    `;

    document.body.appendChild(login);

    document.getElementById("tt-login-form")
        .addEventListener("submit", handleLogin);
}

let loginType = "cafe";

function switchLoginType(type) {
    loginType = type;

    document.getElementById("tt-cafe-tab")
        .classList.toggle("active", type === "cafe");

    document.getElementById("tt-master-tab")
        .classList.toggle("active", type === "master");

    document.getElementById("tt-login-error").textContent = "";
}

async function handleLogin(event) {
    event.preventDefault();

    const username = document.getElementById("tt-login-username").value.trim();
    const password = document.getElementById("tt-login-password").value;

    const button = document.querySelector(".tt-login-button");
    const errorBox = document.getElementById("tt-login-error");

    button.disabled = true;
    button.textContent = "Please wait...";
    errorBox.textContent = "";

    try {
        const result = await sendAdminRequest({
            action: loginType === "master" ? "loginMaster" : "loginCafe",
            username: username,
            password: password
        });

        saveSession(result);

        document.getElementById("tt-login-screen").remove();

        await initializeDashboard();

    } catch (error) {
        errorBox.textContent = error.message;
    } finally {
        button.disabled = false;
        button.textContent = "Login to Dashboard";
    }
}


// ==========================================
// DASHBOARD INITIALIZATION
// ==========================================

async function initializeDashboard() {
    if (currentRole === "master") {
        await initializeMasterDashboard();
        return;
    }

    if (currentRole === "cafe") {
        await initializeCafeDashboard();
        return;
    }

    throw new Error("Invalid login role.");
}

function addLogoutButton() {
    if (document.getElementById("tt-logout-button")) return;

    const sidebar = document.querySelector(".sidebar");

    if (!sidebar) return;

    const button = document.createElement("button");

    button.id = "tt-logout-button";
    button.textContent = "Logout";

    button.style.cssText = `
        width:100%;
        padding:12px;
        margin-top:15px;
        background:#3a302b;
        border:1px solid #554840;
        border-radius:8px;
        color:white;
        cursor:pointer;
        font-weight:700;
    `;

    button.onclick = logout;

    const bottom = sidebar.querySelector(".sidebar-bottom");

    (bottom || sidebar).appendChild(button);
}

function updateCafeBranding() {
    if (!currentCafe) return;

    const heading = document.querySelector(".admin-brand h2");

    if (heading) {
        heading.textContent = currentCafe.cafeName || "TableTap";
    }

    const profileName = document.querySelector(".admin-profile strong");
    const profileRole = document.querySelector(".admin-profile small");

    if (profileName) {
        profileName.textContent = currentCafe.ownerName || currentCafe.cafeName;
    }

    if (profileRole) {
        profileRole.textContent = "Cafe Owner";
    }

    const tag = document.querySelector(".admin-tag");

    if (tag) {
        tag.textContent = currentCafe.cafeName || "Cafe Dashboard";
    }
}


// ==========================================
// CAFE OWNER DASHBOARD
// ==========================================

async function initializeCafeDashboard() {

    const dashboard = document.querySelector(".dashboard");

    if (dashboard) {
        dashboard.style.display = "flex";
    }

    addLogoutButton();
    updateCafeBranding();
    await loadOwnerSubscription();
    void loadRenewalPlans();
    await loadAdminCategories();

    await loadAdminMenu();
    await loadAdminOrders();

    updateStatistics();

    // Start automatic order refresh
    startAutoOrderRefresh();

}
async function loadAdminMenu() {
    const requestToken = getToken();
    const requestCafe = getCafeId();
    const tableBody = document.getElementById("menu-table-body");

    if (tableBody) {
        tableBody.innerHTML = `
            <tr><td colspan="6">Loading menu...</td></tr>
        `;
    }

    try {
        const result = await sendAdminGet({
            action: "cafeGetMenu",
            token: getToken()
        });
        if (requestToken !== getToken() || requestCafe !== getCafeId()) return false;
        const data = result.menu;

        if (!Array.isArray(data)) {
            throw new Error("Invalid menu response.");
        }

        adminMenuCache = data.map(item => ({
            id: String(item.id),
            name: item.name || "",
            category: item.category || "",
            price: Number(item.price) || 0,
            description: item.description || "",
            image: TTImages.stored(item.image),
            available: item.available !== false
        }));

        menuLoadedFromSheet = true;

        renderAdminMenu();
        renderCategories();
        updateStatistics();
        return true;

    } catch (error) {
        if (requestToken !== getToken() || requestCafe !== getCafeId()) return false;
        menuLoadedFromSheet = false;
        adminMenuCache = [];
        console.error("Menu loading error:", error);

        if (tableBody) {
            tableBody.innerHTML = `
                <tr><td colspan="6">
                    ${escapeHTML(error.message)}
                </td></tr>
            `;
        }

        alert("Menu load nahi hua: " + error.message);
        return false;
    }
}

let isLoadingAdminOrders = false;

async function loadAdminOrders(silent = false) {

    if (isLoadingAdminOrders) return;

    isLoadingAdminOrders = true;

    const ordersList = document.getElementById("orders-list");

    if (ordersList && !silent) {
        ordersList.innerHTML = "<p>Loading orders...</p>";
    }

    try {

        const result = await sendAdminGet({
            action: "cafeGetOrders",
            token: getToken()
        });

        const updatedOrders = (result.orders || []).map(order => ({
            id: String(order.orderId || ""),
            orderNumber: String(order.orderId || ""),
            customerName: order.customer || "",
            tableNumber: order.table || "",
            date: order.date || "",
            items: order.items || "",
            quantity: Number(order.quantity) || 0,
            total: Number(order.total) || 0,
            status: order.status || "New",
            instructions: order.instructions || "",
            paymentMethod: order.paymentMethod || "Not Recorded",

allowedStatuses: Array.isArray(order.allowedStatuses)
    ? order.allowedStatuses
    : [order.status || "New"],
            paymentStatus: order.paymentStatus || "Not Recorded",
            paymentReference: order.paymentReference || "",
            paymentVerifiedAt: order.paymentVerifiedAt || ""
        }));
        // Detect newly received orders
const previousOrderIds = new Set(
    adminOrdersCache.map(order => order.id)
);

const hasNewOrders =
    ordersLoadedFromSheet &&
    updatedOrders.some(order =>
        order.status === "New" &&
        !previousOrderIds.has(order.id)
    );

if (hasNewOrders) {
    playNewOrderSound();
}
        const hasChanges =
            JSON.stringify(adminOrdersCache) !==
            JSON.stringify(updatedOrders);

        adminOrdersCache = updatedOrders;

        ordersLoadedFromSheet = true;

        if (hasChanges || !silent) {
            renderOrders();
            updateStatistics();
        }

    } catch (error) {

        console.error("Orders loading error:", error);

        if (!silent) {

            if (ordersList) {
                ordersList.innerHTML =
                    `<p>${escapeHTML(error.message)}</p>`;
            }

            alert("Orders load nahi hue: " + error.message);
        }

    } finally {

        isLoadingAdminOrders = false;

    }
}


// ==========================================
// SIDEBAR NAVIGATION
// ==========================================
function showSection(sectionId, clickedLink) {
    document.querySelectorAll(".page-section").forEach(section => {
        section.style.display = "none";
    });

    const selectedSection = document.getElementById(sectionId);

    if (!selectedSection) return;

    selectedSection.style.display = "block";

    document.querySelectorAll(".nav-link").forEach(link => {
        link.classList.remove("active");
    });

    if (clickedLink) {
        clickedLink.classList.add("active");
    }

    if (sectionId === "dashboard-section") {
        updateStatistics();
        loadOwnerSubscription();
    }

    if (sectionId === "menu-section") {
        renderAdminMenu();
    }

    if (sectionId === "categories-section") {

        const categoryList = document.getElementById("category-list");

        if (categoryList) {
            categoryList.textContent = "Loading categories...";
        }

        loadAdminCategories()
            .then(() => {
                renderCategories();
            })
            .catch(error => {
                if (categoryList) {
                    categoryList.textContent =
                        "Unable to load categories: " + error.message;
                }
            });

    }

    if (sectionId === "profile-section") {
        loadCafeProfile();
    }

    if (sectionId === "orders-section") {
        loadAdminOrders();
    }

    if (sectionId === "payment-section") {
        loadPaymentSettings();
    }

    if (sectionId === "renewal-section") {
        loadRenewalPlans();
    }

    if (sectionId === "reports-section") {
        loadSalesReport();
    }

    if (sectionId === "settings-section") {
        resetPasswordForm();
    }

    if (sectionId === "qr-section") {
        generateCafeQRCode();
    }
}


// ==========================================
// MENU RENDERING
// ==========================================

function renderAdminMenu() {
    const tableBody = document.getElementById("menu-table-body");

    if (!tableBody) return;

    if (!adminMenuCache.length) {
        tableBody.innerHTML = `
            <tr><td colspan="6">No menu items found.</td></tr>
        `;
        return;
    }

    tableBody.innerHTML = adminMenuCache.map(item => `
        <tr>
            <td>
                ${TTImages.isRef(item.image)
            ? `<img data-tt-image-ref="${escapeHTML(item.image)}" alt="${escapeHTML(item.name)}" width="50" height="50" style="display:none;object-fit:cover;border-radius:8px;"><span class="managed-image-placeholder">Loading…</span>`
            : item.image
            ? `<img src="${escapeHTML(safeHttpImage(item.image))}" referrerpolicy="no-referrer"
                        alt="${escapeHTML(item.name)}"
                        width="50" height="50"
                        style="object-fit:cover;border-radius:8px;"
                        onerror="this.style.display='none'">`
            : "No Image"
        }
            </td>

            <td>${escapeHTML(item.name)}</td>
            <td>${escapeHTML(item.category)}</td>
            <td>₹${Number(item.price) || 0}</td>

            <td>
                <div class="menu-stock-control">
                    <span class="menu-stock-badge ${item.available ? "is-in-stock" : "is-out-of-stock"}">
                        ${item.available ? "In Stock" : "Out of Stock"}
                    </span>
                    <button type="button" class="menu-stock-button ${item.available ? "mark-out" : "mark-in"}"
                        data-stock-item="${escapeHTML(item.id)}"
                        aria-label="${item.available ? "Mark Out of Stock: " : "Mark In Stock: "}${escapeHTML(item.name)}"
                        ${stockUpdates.has(getToken() + ":" + item.id) ? "disabled" : ""}>
                        ${stockUpdates.has(getToken() + ":" + item.id) ? "Saving…" : item.available ? "Mark Out of Stock" : "Mark In Stock"}
                    </button>
                </div>
            </td>

            <td>
                <button type="button" data-edit-item="${escapeHTML(item.id)}">
                    Edit
                </button>

                <button type="button" data-delete-item="${escapeHTML(item.id)}">
                    Delete
                </button>
            </td>
        </tr>
    `).join("");

    tableBody.querySelectorAll("[data-tt-image-ref]").forEach(img=>{
        const placeholder=img.nextElementSibling;
        adminImageLoader.setPhoto(img,img.dataset.ttImageRef,{lazy:true,onReady:()=>{if(placeholder)placeholder.hidden=true;},onError:()=>{if(placeholder)placeholder.textContent="Unavailable";}});
    });

    tableBody.querySelectorAll("[data-stock-item]").forEach(button =>
        button.addEventListener("click", () => setMenuAvailability(button.dataset.stockItem, button)));
    tableBody.querySelectorAll("[data-edit-item]").forEach(button =>
        button.addEventListener("click", () => editItem(button.dataset.editItem)));
    tableBody.querySelectorAll("[data-delete-item]").forEach(button =>
        button.addEventListener("click", () => deleteItem(button.dataset.deleteItem)));

    updateStatistics();
}


// Change only availability, never overwrite price, category, image or description.
async function setMenuAvailability(id, button) {
    const token = getToken();
    const cafeId = getCafeId();
    const item = adminMenuCache.find(entry => String(entry.id) === String(id));
    if (currentRole !== "cafe" || !token || !menuLoadedFromSheet || !item) return;
    const key = token + ":" + id;
    if (stockUpdates.has(key)) return;
    const available = item.available === false;
    stockUpdates.add(key);
    if (button) {
        button.disabled = true;
        button.textContent = "Saving…";
    }
    try {
        const result = await sendAdminRequest({
            action: "cafeSetMenuAvailability", token, id: String(id), available
        });
        if (result.available !== available || String(result.id) !== String(id)) {
            throw new Error("Stock status could not be confirmed. Check the updated backend.");
        }
        if (getToken() === token && getCafeId() === cafeId) {
            const savedItem = adminMenuCache.find(entry => String(entry.id) === String(id));
            if (savedItem) savedItem.available = result.available;
        }
    } catch (error) {
        if (getToken() === token && getCafeId() === cafeId) {
            alert("Availability update not confirmed: " + error.message + ". Refreshing menu.");
            await loadAdminMenu();
        }
    } finally {
        stockUpdates.delete(key);
        if (getToken() === token && getCafeId() === cafeId && menuLoadedFromSheet) renderAdminMenu();
    }
}

// ==========================================
// STATISTICS
// ==========================================

function updateStatistics() {
    const totalRevenue = adminOrdersCache.reduce(
        (sum, order) => sum + (Number(order.total) || 0), 0
    );

    const pendingOrders = adminOrdersCache.filter(order =>
        ["New", "Pending"].includes(order.status)
    ).length;

    const totalItems = document.getElementById("total-items");
    const totalOrders = document.getElementById("total-orders");
    const revenue = document.getElementById("total-revenue");
    const pending = document.getElementById("pending-orders");

    if (totalItems) totalItems.textContent = adminMenuCache.filter(item => item.available !== false).length;

    if (totalOrders) {
        totalOrders.textContent = ordersLoadedFromSheet
            ? adminOrdersCache.length : "—";
    }

    if (revenue) {
        revenue.textContent = ordersLoadedFromSheet
            ? "₹" + totalRevenue : "—";
    }

    if (pending) {
        pending.textContent = ordersLoadedFromSheet
            ? pendingOrders : "—";
    }
}


// ==========================================
// CATEGORIES
// ==========================================

function renderCategories() {

    const categoryList = document.getElementById("category-list");

    if (!categoryList) return;

    categoryList.innerHTML = "";

    if (adminCategoriesCache.length === 0) {

        categoryList.innerHTML =
            "<p>No categories available. Add your first category.</p>";

        return;

    }

    adminCategoriesCache.forEach(category => {

        const itemCount = adminMenuCache.filter(item =>
            String(item.category).trim().toLowerCase() ===
            String(category.name).trim().toLowerCase()
        ).length;

        const row = document.createElement("div");

        row.className = "category-row";

        row.innerHTML = `
            <div class="category-info">
                <strong>${escapeHTML(category.name)}</strong>
                <span>${itemCount} Items</span>
            </div>

            <div class="category-actions">
                <button type="button" class="category-edit-btn">
                    Edit
                </button>

                <button type="button" class="category-delete-btn">
                    Delete
                </button>
            </div>
        `;

        row.querySelector(".category-edit-btn")
            .addEventListener("click", () => {
                editCategory(category.id);
            });

        row.querySelector(".category-delete-btn")
            .addEventListener("click", () => {
                deleteCategory(category.id);
            });

        categoryList.appendChild(row);

    });

}


// ==========================================
// MENU MODAL
// ==========================================

function openAddModal() {
    const form = document.getElementById("menu-form");
    const modal = document.getElementById("item-modal");

    if (form) form.reset();
    itemPicker?.reset("");

    const id = document.getElementById("item-id");
    if (id) id.value = "";

    const title = document.getElementById("modal-title");
    if (title) title.textContent = "Add New Item";

    if (modal) modal.classList.add("show");
}

function closeAddModal() {
    document.getElementById("item-modal")?.classList.remove("show");
}

function editItem(id) {
    const item = adminMenuCache.find(
        entry => String(entry.id) === String(id)
    );

    if (!item) {
        alert("Menu item not found.");
        return;
    }

    document.getElementById("item-id").value = item.id;
    document.getElementById("item-name").value = item.name;
    document.getElementById("item-category").value = item.category;
    document.getElementById("item-price").value = item.price;
    document.getElementById("item-description").value = item.description;
    itemPicker?.reset(item.image);

    document.getElementById("modal-title").textContent = "Edit Menu Item";

    document.getElementById("item-modal").classList.add("show");
}


// ==========================================
// SAVE MENU ITEM
// ==========================================

function attachMenuForm() {
    const form = document.getElementById("menu-form");

    if (!form || form.dataset.ttBound === "true") return;

    form.dataset.ttBound = "true";
    itemPicker=TTImages.createPicker({file:"item-image-file",url:"item-image",preview:"item-image-preview",status:"item-image-status",remove:"item-image-remove",kind:"food",loader:adminImageLoader});


    form.addEventListener("submit", async function (event) {
        event.preventDefault();

        if (!menuLoadedFromSheet) {
            alert("Menu abhi load nahi hua.");
            return;
        }

        const id = document.getElementById("item-id").value.trim();
        const name = document.getElementById("item-name").value.trim();
        const category = document.getElementById("item-category").value;
        const price = Number(document.getElementById("item-price").value);
        const description = document.getElementById("item-description").value.trim();


        if (!name || !category || !Number.isFinite(price) || price < 0) {
            alert("Please enter valid menu details.");
            return;
        }

        const button = form.querySelector('button[type="submit"]');

        if (button) button.disabled = true;

        try {
            const photo=itemPicker?.payload() || {value:document.getElementById("item-image").value.trim()};
            await sendAdminRequest({
                action: "cafeSaveMenuItem",
                token: getToken(),
                id: id,
                name: name,
                category: category,
                price: price,
                description: description,
                image: photo.value,
                ...(photo.imageData ? {imageData:photo.imageData} : {}),
                ...(!id ? {available: true} : {})
            });

            await loadAdminMenu();

            closeAddModal();

            alert(id
                ? "Menu item updated successfully!"
                : "Menu item added successfully!"
            );

        } catch (error) {
            alert("Menu save nahi hua: " + error.message);
        } finally {
            if (button) button.disabled = false;
        }
    });
}

async function deleteItem(id) {
    const item = adminMenuCache.find(
        entry => String(entry.id) === String(id)
    );

    if (!item) return;

    if (!confirm("Delete " + item.name + "?")) return;

    try {
        await sendAdminRequest({
            action: "cafeDeleteMenuItem",
            token: getToken(),
            id: String(id)
        });

        await loadAdminMenu();

        alert("Menu item deleted successfully!");

    } catch (error) {
        alert("Delete nahi hua: " + error.message);
    }
}


// ==========================================
// CAFE PROFILE
// Current profile form is local-only.
// Backend profile editing will be connected
// after its API is added.
// ==========================================

function loadCafeProfile() {
    const name = document.getElementById("cafe-name");
    const phone = document.getElementById("cafe-phone");
    const address = document.getElementById("cafe-address");
    const logoUrl = document.getElementById("cafe-logo-url");
    const logoPreview = document.getElementById("cafe-logo-preview");

    if (!currentCafe) return;

    if (name) name.value = currentCafe.cafeName || "";
    document.getElementById("profile-display-name").textContent = currentCafe.cafeName || "Your Cafe";
    if (phone) phone.value = currentCafe.phone || "";
    if (address) address.value = currentCafe.address || "";

    logoPicker?.reset(currentCafe.logoUrl || "");
}
function attachProfileForm() {
    const form = document.getElementById("cafe-profile-form");
    if (!form || form.dataset.ttBound === "true") return;
    form.dataset.ttBound = "true";
    logoPicker=TTImages.createPicker({file:"cafe-logo-file",url:"cafe-logo-url",preview:"cafe-logo-preview",status:"cafe-logo-status",remove:"cafe-logo-remove",kind:"logo",loader:adminImageLoader});

    form.addEventListener("submit", async function (event) {
        event.preventDefault();

        const cafeName = document.getElementById("cafe-name").value.trim();
        const phone = document.getElementById("cafe-phone").value.trim();
        const address = document.getElementById("cafe-address").value.trim();


        if (!cafeName) {
            alert("Please enter cafe name.");
            return;
        }

        const button=form.querySelector('button[type="submit"]');
        if(button)button.disabled=true;
        try {
            const photo=logoPicker?.payload() || {value:document.getElementById("cafe-logo-url").value.trim()};
            const result = await sendAdminRequest({
                action: "cafeUpdateProfile",
                token: getToken(),
                cafeName: cafeName,
                phone: phone,
                address: address,
                logoUrl: photo.value,
                ...(photo.imageData ? {logoImageData:photo.imageData} : {})
            });
            if (!result.cafe) throw new Error("Could not refresh saved profile.");
            currentCafe = {...currentCafe, ...result.cafe};

            updateCafeBranding();
            if (currentSession) { currentSession.cafe = currentCafe; sessionStorage.setItem(SESSION_KEY, JSON.stringify(currentSession)); }
            loadCafeProfile();
            alert("Cafe profile updated successfully!");

        } catch (error) {
            console.error("Profile update error:", error);
            alert(error.message || "Profile update failed.");
        } finally {
            if(button)button.disabled=false;
        }
    });
}

// ==========================================
// ORDERS
// ==========================================

function renderOrders() {
    invalidateBillIfChanged();
    const ordersList = document.getElementById("orders-list");

    if (!ordersList) return;

    const statuses = [
        "New", "Accepted", "Preparing", "Ready", "Completed", "Cancelled"
    ];

    const counts = {
        total: adminOrdersCache.length,
        new: adminOrdersCache.filter(o => o.status === "New").length,
        preparing: adminOrdersCache.filter(o => o.status === "Preparing").length,
        completed: adminOrdersCache.filter(o => o.status === "Completed").length
    };

    const countIds = {
        total: "orders-total-count",
        new: "orders-new-count",
        preparing: "orders-preparing-count",
        completed: "orders-completed-count"
    };

    Object.keys(countIds).forEach(key => {
        const element = document.getElementById(countIds[key]);
        if (element) element.textContent = counts[key];
    });

    if (!ordersLoadedFromSheet) {
        ordersList.innerHTML = "<p>Orders abhi load nahi hue.</p>";
        return;
    }

    if (!adminOrdersCache.length) {
        ordersList.innerHTML = "<p>No orders received yet.</p>";
        return;
    }

    ordersList.innerHTML = adminOrdersCache.map(order => {
        const orderId = String(order.id || "");
        const statusOptions = statuses.filter(status =>
    status === order.status ||
    order.allowedStatuses?.includes(status)
);

const paymentPending =
    ["Online UPI", "Cashfree"].includes(order.paymentMethod) &&
    order.paymentStatus !== "Paid";

        return `
            <div class="content-card order-card">

                <h3>Order #${escapeHTML(order.orderNumber)}</h3>

                <p><strong>Customer:</strong>
                    ${escapeHTML(order.customerName)}
                </p>

                <p><strong>Table:</strong>
                    ${escapeHTML(order.tableNumber)}
                </p>

                <p><strong>Date:</strong>
                    ${escapeHTML(order.date)}
                </p>

                <p><strong>Items:</strong>
                    ${escapeHTML(order.items)}
                </p>

                <p><strong>Total Quantity:</strong>
                    ${Number(order.quantity) || 0}
                </p>

                <h3>Total: ₹${Number(order.total) || 0}</h3>

                ${order.instructions
                ? `<p><strong>Instructions:</strong>
                        ${escapeHTML(order.instructions)}</p>`
                : ""
            }

                <div class="payment-details">
                    <p><strong>Payment method:</strong> ${escapeHTML(order.paymentMethod)}</p>
                    <p><strong>Payment status:</strong> <span class="payment-status ${order.paymentStatus === "Paid" ? "payment-paid" : ""}">${escapeHTML(order.paymentStatus)}</span></p>
                    ${order.paymentReference ? `<p>Reference: ${escapeHTML(order.paymentReference)}</p>` : ""}
                    ${order.paymentVerifiedAt ? `<p>Verified: ${escapeHTML(order.paymentVerifiedAt)}</p>` : ""}
                    ${order.paymentMethod === "Online UPI" && order.paymentStatus === "Verification Pending" && order.status !== "Cancelled" ? `<button type="button" class="primary-button" data-verify-order="${escapeHTML(orderId)}">Mark as Paid</button>` : ""}
                </div>
                <div class="order-status-control">
                ${paymentPending &&
    !["Completed", "Cancelled"].includes(order.status)
    ? `<p style="color:#b45309; font-weight:600;">
        Waiting for payment confirmation.
       </p>`
    : ""
}
                    <label><strong>Order Status:</strong></label>

                    <select
                        data-order-status="${escapeHTML(orderId)}"
${statusOptions.length <= 1 ? "disabled" : ""}
                    >
                        ${statusOptions.map(status => `
                            <option value="${status}"
                                ${order.status === status ? "selected" : ""}>
                                ${status}
                            </option>
                        `).join("")}
                    </select>
                </div>

                <div class="bill-order-action">
                    <button type="button" class="bill-order-button"
                        data-print-bill="${escapeHTML(orderId)}"
                        ${order.status === "Cancelled" ? 'disabled title="Cancelled order"' : ""}>
                        🧾 Print Bill
                    </button>
                </div>

            </div>
        `;
    }).join("");

    ordersList.querySelectorAll("[data-print-bill]").forEach(button => {
        button.addEventListener("click", () => openOrderBill(button.dataset.printBill));
    });
    ordersList.querySelectorAll("[data-order-status]").forEach(select => {
        select.addEventListener("change", async () => {
            select.disabled = true;
            await updateOrderStatus(select.dataset.orderStatus, select.value);
        });
    });
    ordersList.querySelectorAll("[data-verify-order]").forEach(button => {
        button.addEventListener("click", () => verifyOrderPayment(button.dataset.verifyOrder, button));
    });
    updateStatistics();
}

async function updateOrderStatus(orderId, newStatus) {

    const order = adminOrdersCache.find(
        item => String(item.id) === String(orderId)
    );

    if (!order) return;

    if (!order.allowedStatuses?.includes(newStatus)) {

        alert("This order status is currently unavailable.");

        renderOrders();

        return;
    }

    try {

        const result = await sendAdminRequest({
            action: "cafeUpdateOrderStatus",
            token: getToken(),
            orderId,
            status: newStatus
        });

        const current = adminOrdersCache.find(
            item => String(item.id) === String(orderId)
        );

        if (current) {

            current.status = result.status;

            current.allowedStatuses =
                result.allowedStatuses || [result.status];
        }

        renderOrders();

        updateStatistics();

        alert("Order status updated!");

    } catch (error) {

        alert("Status update nahi hua: " + error.message);

        renderOrders();
    }
}


// ==========================================
// MASTER ADMIN DASHBOARD
// ==========================================

async function initializeMasterDashboard() {
    const dashboard = document.querySelector(".dashboard");

    if (dashboard) {
        dashboard.style.display = "none";
    }

    addMasterStyles();

    await loadMasterDashboard();
    await loadMasterRenewals();
}

function addMasterStyles() { /* Styles are in css/admin.css. */ }

function createMasterRoot() {
    if (document.getElementById("tt-master-root")) return;

    const root = document.createElement("main");

    root.id = "tt-master-root";

    root.innerHTML = `
        <div class="tt-master-header">
            <div>
                <h1>TableTap Master Admin</h1>
                <p>Manage all cafes from one place.</p>
            </div>

            <button class="tt-master-button secondary" onclick="logout()">
                Logout
            </button>
        </div>

        <div class="tt-master-stats">
            <div class="tt-master-stat">
                <span>Total Cafes</span>
                <h2 id="tt-total-cafes">—</h2>
            </div>

            <div class="tt-master-stat">
                <span>Active Accounts</span>
                <h2 id="tt-active-cafes">—</h2>
            </div>

            <div class="tt-master-stat">
                <span>Total Orders</span>
                <h2 id="tt-total-orders">—</h2>
            </div>

            <div class="tt-master-stat">
                <span>Today's Order Value</span>
                <h2 id="tt-today-revenue">—</h2>
            </div>
        </div>

        <div class="tt-master-card">
            <h2>Create New Cafe Account</h2>

            <form id="tt-create-cafe-form" class="tt-master-form">

                <div>
                    <label>Cafe Name</label>
                    <input id="tt-new-cafe-name" required>
                </div>

                <div>
                    <label>Owner Name</label>
                    <input id="tt-new-owner-name" required>
                </div>

                <div>
                    <label>Username</label>
                    <input id="tt-new-username" required>
                </div>

                <div>
                    <label>Password (12–128 characters)</label>
                    <input id="tt-new-password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required>
                </div>

                <div>
                    <label>Phone</label>
                    <input id="tt-new-phone">
                </div>

                <div>
                    <label>Plan</label>
                    <select id="tt-new-plan">
                        <option value="Trial">Trial</option>
                        <option value="Basic">Basic</option>
                        <option value="Pro">Pro</option>
                        <option value="Premium">Premium</option>
                    </select>
                </div>

                <div>
                    <label for="tt-new-subscription-start">Subscription start (IST)</label>
                    <input id="tt-new-subscription-start" type="date" required>
                </div>
                <div>
                    <label for="tt-new-subscription-expiry">Expiry date (inclusive)</label>
                    <input id="tt-new-subscription-expiry" type="date" required>
                </div>

                <div class="tt-master-full">
                    <label>Address</label>
                    <input id="tt-new-address">
                </div>

                <div class="tt-master-full">
                    <label>Logo URL</label>
                    <input id="tt-new-logo">
                </div>

                <div class="tt-master-full">
                    <button class="tt-master-button" type="submit">
                        Create Cafe Account
                    </button>
                </div>

            </form>

            <p id="tt-create-cafe-message"></p>
        </div>

        <div class="tt-master-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
                <h2>Cafe Management</h2>

                <button class="tt-master-button secondary"
                    onclick="loadMasterDashboard()">
                    Refresh
                </button>
            </div>

            <p class="subscription-overview" id="subscription-overview" role="status"></p>
            <div class="tt-master-table-wrap">
                <table class="tt-master-table tt-subscriptions-table">
                    <thead>
                        <tr>
                            <th>Cafe ID</th>
                            <th>Cafe Name</th>
                            <th>Owner</th>
                            <th>Username</th>
                            <th>New Password</th>
                            <th>Login Action</th>
                            <th>Plan</th>
                            <th>Account Status</th>
                            <th>Subscription</th>
                        </tr>
                    </thead>

                    <tbody id="tt-cafes-table">
                        <tr><td colspan="9">Loading cafes...</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
    `;

    document.body.appendChild(root);

    document.getElementById("tt-create-cafe-form")
        .addEventListener("submit", createCafeAccount);
    document.getElementById("tt-new-subscription-start").value = indiaToday();
}

async function loadMasterDashboard() {
    createMasterRoot();

    try {
        const [dashboard, cafeData] = await Promise.all([
            sendAdminGet({
                action: "masterGetDashboard",
                token: getToken()
            }),
            sendAdminGet({
                action: "masterGetCafes",
                token: getToken()
            })
        ]);

        document.getElementById("tt-total-cafes").textContent =
            dashboard.totalCafes ?? 0;

        document.getElementById("tt-active-cafes").textContent =
            dashboard.activeCafes ?? 0;

        document.getElementById("tt-total-orders").textContent =
            dashboard.totalOrders ?? 0;

        document.getElementById("tt-today-revenue").textContent =
            "₹" + (dashboard.todayRevenue ?? 0);

        adminCafesCache = cafeData.cafes || [];
        const overview = document.getElementById("subscription-overview");
        if (overview) {
            overview.textContent = (dashboard.expiredSubscriptions ?? 0) + " expired · " +
                (dashboard.unconfiguredSubscriptions ?? 0) + " need dates / correction";
        }

        renderMasterCafes();

    } catch (error) {
        console.error("Master dashboard error:", error);
        alert("Master dashboard load nahi hua: " + error.message);
    }
}

async function createCafeAccount(event) {
    event.preventDefault();

    const form = document.getElementById("tt-create-cafe-form");
    const message = document.getElementById("tt-create-cafe-message");

    const button = form.querySelector('button[type="submit"]');

    button.disabled = true;
    message.textContent = "Creating cafe account...";

    try {
        const result = await sendAdminRequest({
            action: "masterCreateCafe",
            token: getToken(),

            cafeName: document.getElementById("tt-new-cafe-name").value.trim(),
            ownerName: document.getElementById("tt-new-owner-name").value.trim(),
            username: document.getElementById("tt-new-username").value.trim(),
            password: document.getElementById("tt-new-password").value,
            phone: document.getElementById("tt-new-phone").value.trim(),
            address: document.getElementById("tt-new-address").value.trim(),
            logoUrl: document.getElementById("tt-new-logo").value.trim(),
            plan: document.getElementById("tt-new-plan").value,
            startDate: document.getElementById("tt-new-subscription-start").value,
            expiryDate: document.getElementById("tt-new-subscription-expiry").value
        });

        message.textContent =
            "Cafe created successfully! Cafe ID: " + result.cafe.cafeId;

        form.reset();
        document.getElementById("tt-new-subscription-start").value = indiaToday();

        await loadMasterDashboard();

    } catch (error) {
        message.textContent = "Error: " + error.message;
    } finally {
        button.disabled = false;
    }
}


function renderMasterCafes() {
    const table = document.getElementById("tt-cafes-table");

    if (!table) return;

    if (!adminCafesCache.length) {
        table.innerHTML = `
            <tr><td colspan="9">No cafes found.</td></tr>
        `;
        return;
    }

    table.innerHTML = adminCafesCache.map(cafe => `
        <tr>
            <td>${escapeHTML(cafe.cafeId)}</td>
            <td>${escapeHTML(cafe.cafeName)}</td>
            <td>${escapeHTML(cafe.ownerName)}</td>

            <td>
                <input
                    type="text"
                    id="cafe-username-${escapeHTML(cafe.cafeId)}"
                    value="${escapeHTML(cafe.username || "")}"
                    placeholder="Enter username"
                >
            </td>

            <td>
                <input
                    type="password"
                    id="cafe-password-${escapeHTML(cafe.cafeId)}"
                    placeholder="New password (12–128 characters)" maxlength="128" autocomplete="new-password"
                >
            </td>

            <td>
                <button type="button" data-save-credentials="${escapeHTML(cafe.cafeId)}">
                    Save Login
                </button>
            </td>

            <td>
                <select data-cafe-plan="${escapeHTML(cafe.cafeId)}">
                    ${["Trial", "Basic", "Pro", "Premium"].map(plan => `
                        <option value="${plan}"
                            ${cafe.plan === plan ? "selected" : ""}>
                            ${plan}
                        </option>
                    `).join("")}
                </select>
            </td>

            <td>
                <select data-cafe-status="${escapeHTML(cafe.cafeId)}">
                    ${["Active", "Inactive", "Suspended"].map(status => `
                        <option value="${status}"
                            ${cafe.status === status ? "selected" : ""}>
                            ${status}
                        </option>
                    `).join("")}
                </select>
            </td>
            <td class="master-subscription-cell">
                ${renderMasterSubscription(cafe.subscription)}
                <button type="button" class="subscription-manage" data-manage-subscription="${escapeHTML(cafe.cafeId)}">Manage / Renew</button>
            </td>
        </tr>
    `).join("");
    table.querySelectorAll("[data-save-credentials]").forEach(button =>
        button.addEventListener("click", () => saveCafeCredentials(button.dataset.saveCredentials)));
    table.querySelectorAll("[data-cafe-plan]").forEach(select =>
        select.addEventListener("change", () => updateCafeField(select.dataset.cafePlan, "plan", select.value)));
    table.querySelectorAll("[data-cafe-status]").forEach(select =>
        select.addEventListener("change", () => updateCafeField(select.dataset.cafeStatus, "status", select.value)));
    table.querySelectorAll("[data-manage-subscription]").forEach(button => {
        button.addEventListener("click", () => openSubscriptionDialog(button.dataset.manageSubscription));
    });
}

async function updateCafeField(cafeId, field, value) {
    const payload = {
        action: "masterUpdateCafe",
        token: getToken(),
        cafeId: cafeId
    };

    payload[field] = value;

    try {
        await sendAdminRequest(payload);
        await loadMasterDashboard();
        alert("Cafe " + field + " updated.");
    } catch (error) {
        alert("Cafe update failed: " + error.message);
        await loadMasterDashboard();
    }
}


async function saveCafeCredentials(cafeId) {
    const usernameInput = document.getElementById(
        "cafe-username-" + cafeId
    );

    const passwordInput = document.getElementById(
        "cafe-password-" + cafeId
    );

    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    if (!username) {
        alert("Please enter a username.");
        usernameInput.focus();
        return;
    }

    if (password && (password.length < 12 || password.length > 128 || !password.trim())) {
        alert("Password must contain 12–128 characters.");
        passwordInput.focus();
        return;
    }

    if (!confirm("Save login credentials for " + cafeId + "?")) {
        return;
    }

    const payload = {
        action: "masterUpdateCafe",
        token: getToken(),
        cafeId: cafeId,
        username: username
    };

    if (password) {
        payload.password = password;
    }

    try {
        const result = await sendAdminRequest(payload);

        alert(result.message || "Cafe login credentials updated.");

        passwordInput.value = "";

        await loadMasterDashboard();

    } catch (error) {
        alert("Credential update failed: " + error.message);
    }
}


// ==========================================
// INITIAL PAGE LOAD
// ==========================================

document.addEventListener("DOMContentLoaded", async function () {

    attachMenuForm();
    attachProfileForm();
    attachCategoryForm();
    attachPaymentForm();
    attachSalesReport();
    attachChangePasswordForm();
    attachSubscriptionControls();

    const categoryCancelBtn =
        document.getElementById("category-cancel-btn");

    if (categoryCancelBtn) {
        categoryCancelBtn.addEventListener(
            "click",
            resetCategoryForm
        );
    }

    const dashboard = document.querySelector(".dashboard");

    if (dashboard) {
        dashboard.style.display = "none";
    }

    if (!restoreSession()) {
        createLoginScreen();
        return;
    }

    try {
        await initializeDashboard();
    } catch (error) {
        console.error("Dashboard initialization error:", error);
        alert(error.message);
        await logout();
    }

});
// ==========================================
// CAFE QR CODE GENERATION
// ==========================================

function generateCafeQRCode() {

    const qrContainer = document.getElementById("cafe-qr-code");
    const menuLink = document.getElementById("cafe-menu-link");

    if (!qrContainer || !menuLink) return;

    if (!currentCafe || !currentCafe.cafeId) {
        alert("Cafe ID not found.");
        return;
    }

    const cafeId = currentCafe.cafeId;

    const customerURL = new URL("index.html", window.location.href);

    customerURL.searchParams.set("cafe", cafeId);

    menuLink.value = customerURL.href;

    qrContainer.innerHTML = "";

    if (typeof QRCode === "undefined") {
        alert("QR Code library not loaded.");
        return;
    }

    new QRCode(qrContainer, {
        text: customerURL.href,
        width: 200,
        height: 200,
        colorDark: "#000000",
        colorLight: "#ffffff",
        correctLevel: QRCode.CorrectLevel.H
    });

}

// ==========================================
// COPY CUSTOMER MENU LINK
// ==========================================

async function copyMenuLink() {

    const menuLink = document.getElementById("cafe-menu-link");

    if (!menuLink || !menuLink.value) {
        alert("Please generate QR Code first.");
        return;
    }

    try {
        await navigator.clipboard.writeText(menuLink.value);

        alert("Customer menu link copied successfully!");

    } catch (error) {
        console.error("Copy link error:", error);
        alert("Unable to copy menu link.");
    }

}

// ==========================================
// DOWNLOAD CAFE QR CODE
// ==========================================

function downloadQRCode() {

    const qrContainer = document.getElementById("cafe-qr-code");

    const canvas = qrContainer?.querySelector("canvas");

    if (!canvas) {
        alert("Please generate QR Code first.");
        return;
    }

    const downloadCanvas = document.createElement("canvas");
    const padding = 20;

    downloadCanvas.width = canvas.width + padding * 2;
    downloadCanvas.height = canvas.height + padding * 2;

    const ctx = downloadCanvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, downloadCanvas.width, downloadCanvas.height);
    ctx.drawImage(canvas, padding, padding);

    const link = document.createElement("a");

    link.download = `TableTap-${currentCafe.cafeId}-QR.png`;
    link.href = downloadCanvas.toDataURL("image/png");

    link.click();

}
// ==========================================
// PRINT CAFE QR CODE
// ==========================================

function printQRCode() {

    const qrContainer = document.getElementById("cafe-qr-code");
    const canvas = qrContainer?.querySelector("canvas");

    if (!canvas) {
        alert("Please generate QR Code first.");
        return;
    }

    const qrImage = canvas.toDataURL("image/png");

    const cafeName = escapeHTML(
        currentCafe.cafeName || "My Cafe"
    );

    const printWindow = window.open("", "_blank");

    if (!printWindow) {
        alert("Please allow popups to print QR Code.");
        return;
    }

    printWindow.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>TableTap - Cafe QR Code</title>

            <style>
                body {
                    font-family: Arial, sans-serif;
                    text-align: center;
                    padding: 40px;
                }

                .qr-card {
                    border: 2px solid #222;
                    border-radius: 20px;
                    padding: 30px;
                    width: 320px;
                    margin: auto;
                }

                h1 {
                    font-size: 28px;
                }

                img {
                    width: 250px;
                    height: 250px;
                    padding: 20px;
                }

                p {
                    color: #555;
                }

                .brand {
                    margin-top: 25px;
                    font-weight: bold;
                    color: #e66b36;
                }
            </style>
        </head>

        <body>

            <div class="qr-card">

                <h1>${cafeName}</h1>

                <h2>SCAN TO ORDER</h2>

                <img src="${qrImage}" alt="Menu QR Code">

                <p>Scan the QR Code to explore our menu
                and place your order.</p>

                <div class="brand">
                    Powered by TableTap
                </div>

            </div>

        </body>
        </html>
    `);

    printWindow.document.close();

    const image = printWindow.document.querySelector("img");

    if (image.complete) {
        printWindow.focus();
        printWindow.print();
    } else {
        image.onload = function () {
            printWindow.focus();
            printWindow.print();
        };
    }

}
// ==========================================
// CATEGORY MANAGEMENT
// ==========================================

async function loadAdminCategories() {

    try {

        const result = await sendAdminGet({
            action: "cafeGetCategories",
            token: getToken()
        });

        if (!Array.isArray(result.categories)) {
            throw new Error("Invalid category data.");
        }

        adminCategoriesCache = result.categories;

        renderCategoryDropdown();

        console.log(
            "Categories loaded:",
            adminCategoriesCache
        );

        return adminCategoriesCache;

    } catch (error) {


        adminCategoriesCache = [];

        renderCategoryDropdown();

        console.error("Category loading error:", error);

        throw error;

    }

}
function attachCategoryForm() {

    const form = document.getElementById("category-form");

    if (!form || form.dataset.bound === "true") return;

    form.dataset.bound = "true";

    form.addEventListener("submit", async function (event) {

        event.preventDefault();

        const idInput = document.getElementById("category-id");
        const nameInput = document.getElementById("category-name");
        const submitBtn = document.getElementById("category-submit-btn");

        const categoryId = idInput.value.trim();
        const categoryName = nameInput.value.trim();

        if (!categoryName) {
            alert("Please enter category name.");
            return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = "Saving...";

        try {

            const payload = {
                action: categoryId
                    ? "cafeEditCategory"
                    : "cafeAddCategory",

                token: getToken(),
                name: categoryName
            };

            if (categoryId) {
                payload.id = categoryId;
            }

            const result = await sendAdminRequest(payload);

            form.reset();
            idInput.value = "";

            document.getElementById("category-form-title")
                .textContent = "Add New Category";

            document.getElementById("category-cancel-btn")
                .style.display = "none";

            // Reload updated categories
            await loadAdminCategories();

            // Reload updated menu items
            await loadAdminMenu();

            // Refresh dashboard UI
            renderCategories();
            renderAdminMenu();
            updateStatistics();

            alert(result.message || "Category saved successfully.");

        } catch (error) {

            alert(error.message);

        } finally {

            submitBtn.disabled = false;

            submitBtn.textContent = idInput.value
                ? "Update Category"
                : "Add Category";

        }

    });

}
function editCategory(categoryId) {

    const category = adminCategoriesCache.find(item =>
        String(item.id) === String(categoryId)
    );

    if (!category) {
        alert("Category not found.");
        return;
    }

    document.getElementById("category-id")
        .value = category.id;

    document.getElementById("category-name")
        .value = category.name;

    document.getElementById("category-form-title")
        .textContent = "Edit Category";

    document.getElementById("category-submit-btn")
        .textContent = "Update Category";

    document.getElementById("category-cancel-btn")
        .style.display = "inline-block";

    document.getElementById("category-form")
        .scrollIntoView({
            behavior: "smooth",
            block: "center"
        });

    document.getElementById("category-name").focus();

}
function resetCategoryForm() {

    const form = document.getElementById("category-form");

    if (!form) return;

    form.reset();

    document.getElementById("category-id")
        .value = "";

    document.getElementById("category-form-title")
        .textContent = "Add New Category";

    document.getElementById("category-submit-btn")
        .textContent = "Add Category";

    document.getElementById("category-cancel-btn")
        .style.display = "none";

}
async function deleteCategory(categoryId) {

    const category = adminCategoriesCache.find(item =>
        String(item.id) === String(categoryId)
    );

    if (!category) {
        alert("Category not found.");
        return;
    }

    const confirmed = confirm(
        'Are you sure you want to delete "' +
        category.name + '"?'
    );

    if (!confirmed) return;

    try {

        const result = await sendAdminRequest({
            action: "cafeDeleteCategory",
            token: getToken(),
            id: categoryId
        });

        alert(result.message || "Category deleted successfully.");

        resetCategoryForm();

        await loadAdminCategories();

        renderCategories();

    } catch (error) {

        alert(error.message);

    }

}
// ======================================
// DYNAMIC CATEGORY DROPDOWN
// ======================================

function renderCategoryDropdown() {

    const dropdown = document.getElementById("item-category");

    if (!dropdown) return;

    const selectedValue = dropdown.value;

    dropdown.innerHTML = "";

    const defaultOption = document.createElement("option");

    defaultOption.value = "";
    defaultOption.textContent = "Select Category";

    dropdown.appendChild(defaultOption);

    adminCategoriesCache.forEach(category => {

        const option = document.createElement("option");

        option.value = category.name;
        option.textContent = category.name;

        dropdown.appendChild(option);

    });

    const categoryExists = adminCategoriesCache.some(
        category => category.name === selectedValue
    );

    dropdown.value = categoryExists ? selectedValue : "";

}
// PAYMENT SETTINGS AND MANUAL VERIFICATION
let paymentSettingsBusy = false;
async function loadPaymentSettings() {
    if (currentRole !== "cafe" || paymentSettingsBusy) return;
    const fields = document.getElementById("payment-fields");
    const message = document.getElementById("payment-message");
    paymentSettingsBusy = true;
    fields.disabled = true;
    message.textContent = "Loading payment settings...";
    try {
        const result = await sendAdminGet({ action: "cafeGetPaymentSettings", token: getToken() });
        const s = result.paymentSettings;
        if (!s) throw new Error("Payment settings unavailable.");
        document.getElementById("payment-cash").checked = s.cashPayment === "Yes";
        document.getElementById("payment-online").checked = s.onlinePayment === "Yes";
        document.getElementById("payment-upi-id").value = s.upiId || "";
        document.getElementById("payment-upi-name").value = s.upiName || "";
        fields.disabled = false;
        message.textContent = "";
    } catch (error) { message.textContent = error.message; }
    finally { paymentSettingsBusy = false; }
}
function attachPaymentForm() {
    const form = document.getElementById("payment-form");
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (currentRole !== "cafe" || paymentSettingsBusy) return;
        const fields = document.getElementById("payment-fields");
        const message = document.getElementById("payment-message");
        const cashPayment = document.getElementById("payment-cash").checked ? "Yes" : "No";
        const onlinePayment = document.getElementById("payment-online").checked ? "Yes" : "No";
        const upiId = document.getElementById("payment-upi-id").value.trim();
        const upiName = document.getElementById("payment-upi-name").value.trim();
        if (cashPayment === "No" && onlinePayment === "No") { message.textContent = "Enable at least one payment method."; return; }
        if (onlinePayment === "Yes" && (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*@[a-zA-Z0-9.-]+$/.test(upiId) || !upiName)) { message.textContent = "Enter a valid UPI ID and account holder name."; return; }
        if (onlinePayment === "Yes" && !confirm("Confirm that " + upiId + " belongs to your cafe.")) return;
        paymentSettingsBusy = true; fields.disabled = true;
        message.textContent = "Saving...";
        try {
            const result = await sendAdminRequest({ action: "cafeUpdatePaymentSettings", token: getToken(), cashPayment, onlinePayment, upiId, upiName });
            message.textContent = result.message || "Payment settings saved.";
        } catch (error) { message.textContent = error.message; }
        finally { paymentSettingsBusy = false; fields.disabled = false; }
    });
}
const verifyingOrders = new Set();

async function verifyOrderPayment(orderId, button) {

    const order = adminOrdersCache.find(o => o.id === orderId);

    if (
        currentRole !== "cafe" ||
        !order ||
        order.paymentMethod !== "Online UPI" ||
        order.paymentStatus !== "Verification Pending" ||
        order.status === "Cancelled" ||
        verifyingOrders.has(orderId)
    ) {
        return;
    }

    if (!confirm(
    "Confirm that the payment has actually been received in your bank account."
)) {
    return;
}

verifyingOrders.add(orderId);

button.disabled = true;

    try {

        await sendAdminRequest({
            action: "cafeVerifyPayment",
            token: getToken(),
            orderId: orderId
        });

        await loadAdminOrders();

    } catch (error) {

        alert(
            "Verification not confirmed: " +
            error.message +
            ". Refresh orders before retrying."
        );

    } finally {

        verifyingOrders.delete(orderId);
        button.disabled = false;

    }

}

// Responsive navigation (presentation only)
document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.getElementById("admin-nav-toggle");
    const sidebar = document.getElementById("admin-sidebar");
    if (!toggle || !sidebar) return;
    const close = () => { sidebar.classList.remove("mobile-open"); toggle.setAttribute("aria-expanded", "false"); };
    toggle.addEventListener("click", () => { const open = sidebar.classList.toggle("mobile-open"); toggle.setAttribute("aria-expanded", String(open)); });
    sidebar.querySelectorAll(".nav-link").forEach(link => link.addEventListener("click", close));
    document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });
});
// ======================================
// AUTOMATIC ORDER REFRESH
// ======================================

let autoOrderRefreshTimer = null;

function startAutoOrderRefresh() {

    if (autoOrderRefreshTimer !== null) {
        clearInterval(autoOrderRefreshTimer);
    }

    autoOrderRefreshTimer = setInterval(() => {

        if (currentRole !== "cafe" || !getToken()) {
            return;
        }

        if (document.hidden) {
            return;
        }

        loadAdminOrders(true);

    }, 10000);
}

function stopAutoOrderRefresh() {

    if (autoOrderRefreshTimer !== null) {

        clearInterval(autoOrderRefreshTimer);

        autoOrderRefreshTimer = null;

    }
}
// ======================================
// NEW ORDER SOUND NOTIFICATION
// ======================================

let orderSoundEnabled = false;
let orderAudioContext = null;

async function toggleOrderSound() {

    const button = document.getElementById("order-sound-toggle");

    if (!button) return;

    if (orderSoundEnabled) {

        orderSoundEnabled = false;

    } else {

        try {

            const AudioContextClass =
                window.AudioContext || window.webkitAudioContext;

            if (!AudioContextClass) {
                throw new Error("Audio is not supported.");
            }

            if (!orderAudioContext) {
                orderAudioContext = new AudioContextClass();
            }

            await orderAudioContext.resume();

            orderSoundEnabled = true;

            playNewOrderSound();

        } catch (error) {

            orderSoundEnabled = false;

            console.error("Sound error:", error);

            alert("Notification sound could not be enabled.");

        }
    }

    button.classList.toggle("active", orderSoundEnabled);

    button.setAttribute("aria-pressed", String(orderSoundEnabled));

    button.textContent = orderSoundEnabled
        ? "🔔 Sound Enabled"
        : "🔕 Enable Sound";
}

function playNewOrderSound() {

    if (!orderSoundEnabled || !orderAudioContext) return;

    if (orderAudioContext.state !== "running") return;

    const now = orderAudioContext.currentTime;

    [880, 1100, 1320].forEach((frequency, index) => {

        const oscillator = orderAudioContext.createOscillator();
        const gain = orderAudioContext.createGain();

        const start = now + index * 0.22;

        oscillator.type = "sine";
        oscillator.frequency.value = frequency;

        gain.gain.setValueAtTime(0.001, start);

        gain.gain.exponentialRampToValueAtTime(
            0.25, start + 0.03
        );

        gain.gain.exponentialRampToValueAtTime(
            0.001, start + 0.18
        );

        oscillator.connect(gain);
        gain.connect(orderAudioContext.destination);

        oscillator.start(start);
        oscillator.stop(start + 0.2);

    });
}

// ==========================================
// ITEMISED BILL PREVIEW AND PRINT
// ==========================================

let billRequestSequence = 0;
let activeBill = null;
let billReturnFocus = null;

function closeOrderBill() {
    clearBillPrintMode();
    billRequestSequence++;
    activeBill = null;
    const dialog = document.getElementById("bill-dialog");
    if (dialog?.open) dialog.close();
    document.getElementById("bill-preview")?.replaceChildren();
    document.getElementById("bill-print-root")?.replaceChildren();
    const button = document.getElementById("bill-print");
    if (button) button.disabled = true;
    if (billReturnFocus?.isConnected) billReturnFocus.focus();
    billReturnFocus = null;
}

function invalidateBillIfChanged() {
    if (!activeBill) return;
    const current = adminOrdersCache.find(order => String(order.id) === String(activeBill.orderId));
    if (!current || current.status !== activeBill.status ||
        current.paymentStatus !== activeBill.paymentStatus ||
        current.paymentMethod !== activeBill.paymentMethod ||
        Number(current.total) !== activeBill.total) {
        activeBill = null;
        const button = document.getElementById("bill-print");
        const message = document.getElementById("bill-message");
        if (button) button.disabled = true;
        if (message) message.textContent = "Order or payment details changed. Close and reopen the bill for the latest details.";
    }
}

function billMoney(value) {
    return Number(value).toFixed(2);
}

function createBillReceipt(bill) {
    const receipt = document.createElement("article");
    receipt.className = "bill-receipt";
    const cafe = bill.cafe || {};
    const payment = bill.paymentStatus || "Not Recorded";
    // All database strings must be escaped before insertion.
    receipt.innerHTML = `
        <header class="bill-receipt-header">
            <div class="bill-receipt-logo"></div>
            <h2>${escapeHTML(cafe.name || "Cafe")}</h2>
            ${cafe.address ? `<p>${escapeHTML(cafe.address)}</p>` : ""}
            ${cafe.phone ? `<p>Tel: ${escapeHTML(cafe.phone)}</p>` : ""}
            <h3>ORDER BILL</h3>
        </header>
        <dl class="bill-meta">
            <div><dt>Order ID</dt><dd>${escapeHTML(bill.orderId)}</dd></div>
            <div><dt>Order date</dt><dd>${escapeHTML(bill.date || "Not recorded")}</dd></div>
            <div><dt>Customer</dt><dd>${escapeHTML(bill.customer || "—")}</dd></div>
            <div><dt>Table</dt><dd>${escapeHTML(bill.table || "—")}</dd></div>
            <div><dt>Order status</dt><dd>${escapeHTML(bill.status)}</dd></div>
        </dl>
        <table class="bill-items-table">
            <colgroup><col class="bill-col-item"><col class="bill-col-qty"><col class="bill-col-rate"><col class="bill-col-amount"></colgroup>
            <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Rate</th><th scope="col">Amount</th></tr></thead>
            <tbody>
                ${bill.items.map(item => `
                    <tr>
                        <td>${escapeHTML(item.name)}</td>
                        <td>${Number(item.quantity)}</td>
                        <td>${billMoney(item.unitPrice)}</td>
                        <td>${billMoney(item.amount)}</td>
                    </tr>
                `).join("")}
            </tbody>
        </table>
        <div class="bill-total-qty"><span>Total quantity</span><strong>${Number(bill.quantity)}</strong></div>
        <div class="bill-grand-total"><span>Total (INR)</span><strong>₹${billMoney(bill.total)}</strong></div>
        <dl class="bill-meta bill-payment-meta">
            <div><dt>Payment method</dt><dd>${escapeHTML(bill.paymentMethod)}</dd></div>
            <div><dt>Payment status</dt><dd>${escapeHTML(payment)}</dd></div>
        </dl>
        ${payment === "Paid" ? "<p class='bill-payment-note'>Payment marked as paid by cafe.</p>" : ""}
        ${payment === "Verification Pending" ? "<p class='bill-payment-note'>UPI payment not yet verified by cafe.</p>" : ""}
        ${payment === "Pay at Counter" ? "<p class='bill-payment-note'>Cash payment at counter; receipt of cash not verified here.</p>" : ""}
        <footer class="bill-receipt-footer">
            <p>Bill generated: ${escapeHTML(bill.generatedAt)}</p>
            <p>Thank you for visiting!</p>
            <p>Powered by TableTap</p>
        </footer>
    `;

    // Uploaded logo bytes are resolved through the authenticated image endpoint
    // before the print preview is prepared. Never interpolate into markup.
    const logoSource=TTImages.isData(cafe.logoUrl)?cafe.logoUrl:safeHttpImage(cafe.logoUrl);
    if(logoSource){
        const image=document.createElement("img");
        image.alt="Cafe logo";
        image.referrerPolicy="no-referrer";
        image.addEventListener("error",()=>image.remove(),{once:true});
        image.src=logoSource;
        receipt.querySelector(".bill-receipt-logo").append(image);
    }
    return receipt;
}

function updateBillPaper() {
    const paper = document.getElementById("bill-paper")?.value;
    const size = ["80mm", "58mm", "a4"].includes(paper) ? paper : "80mm";
    document.getElementById("bill-preview")?.setAttribute("data-paper", size);
    document.getElementById("bill-print-root")?.setAttribute("data-paper", size);
    return size;
}

async function openOrderBill(orderId) {
    if (currentRole !== "cafe" || !getToken() || !orderId) return;
    const dialog = document.getElementById("bill-dialog");
    const preview = document.getElementById("bill-preview");
    const message = document.getElementById("bill-message");
    const printButton = document.getElementById("bill-print");
    if (!dialog || !preview || !message || !printButton) return;

    const request = ++billRequestSequence;
    const token = getToken();
    activeBill = null;
    billReturnFocus = document.activeElement;
    printButton.disabled = true;
    preview.replaceChildren();
    document.getElementById("bill-print-root")?.replaceChildren();
    message.textContent = "Loading original order items…";
    updateBillPaper();
    if (!dialog.open) dialog.showModal();

    try {
        const result = await sendAdminGet({
            action: "cafeGetOrderBill",
            token,
            orderId
        });

        if (request !== billRequestSequence || token !== getToken() || !dialog.open) return;
        let bill = result.bill;
        if (!bill || String(bill.orderId) !== String(orderId) ||
            !Array.isArray(bill.items) || !bill.items.length ||
            !Number.isFinite(bill.total) || bill.total < 0) {
            throw new Error("Bill details are unavailable. Check that the new backend is deployed.");
        }

        if(TTImages.isRef(bill.cafe?.logoUrl)){
            message.textContent="Loading cafe logo…";
            const logoUrl=await adminImageLoader.resolve(bill.cafe.logoUrl);
            if(request!==billRequestSequence||token!==getToken()||!dialog.open)return;
            bill={...bill,cafe:{...bill.cafe,logoUrl}};
        }
        const receipt = createBillReceipt(bill);
        preview.replaceChildren(receipt);
        // The print-only receipt is prepared before a print click;
        // the logo is optional and broken images are removed.
        document.getElementById("bill-print-root").replaceChildren(createBillReceipt(bill));
        activeBill = bill;
        message.textContent = "";
        printButton.disabled = false;
    } catch (error) {
        if (request !== billRequestSequence || !dialog.open) return;
        message.textContent = error.message || "Bill could not be loaded.";
    }
}

function clearBillPrintMode() {
    document.body.classList.remove("bill-printing");
    document.getElementById("bill-page-style")?.remove();
}

function printOrderBill() {
    const dialog = document.getElementById("bill-dialog");
    const root = document.getElementById("bill-print-root");
    if (currentRole !== "cafe" || !getToken() || !dialog?.open ||
        !activeBill || !root?.firstElementChild) return;

    // Use the browser print dialog; no separate popup is needed.
    // Browser/printer settings determine the actual roll length.
    const size = updateBillPaper();
    clearBillPrintMode();
    const style = document.createElement("style");
    style.id = "bill-page-style";
    style.textContent = size === "a4"
        ? "@page { size: A4; margin: 12mm; }"
        : "@page { size: auto; margin: 2mm; }";
    document.head.append(style);
    document.body.classList.add("bill-printing");
    try {
        window.print();
    } catch (error) {
        clearBillPrintMode();
        alert("Printing could not be opened. Please use a browser that supports printing.");
    }
}

document.addEventListener("DOMContentLoaded", () => {
    const dialog = document.getElementById("bill-dialog");
    if (!dialog) return;
    document.getElementById("bill-close")?.addEventListener("click", closeOrderBill);
    document.getElementById("bill-paper")?.addEventListener("change", updateBillPaper);
    document.getElementById("bill-print")?.addEventListener("click", printOrderBill);
    dialog.addEventListener("cancel", event => {
        event.preventDefault();
        closeOrderBill();
    });
    dialog.addEventListener("close", clearBillPrintMode);
    window.addEventListener("afterprint", clearBillPrintMode);
});


// ==========================================
// DAILY / MONTHLY SALES REPORTS
// ==========================================
let salesReport = null;
let salesRequestId = 0;
let salesPage = 0;
const SALES_PAGE_SIZE = 25;

function indiaToday() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const part = name => parts.find(p => p.type === name).value;
    return part("year") + "-" + part("month") + "-" + part("day");
}

function readReportFilters() {
    const period = document.getElementById("report-period").value;
    const date = document.getElementById(period === "monthly" ? "report-month" : "report-day").value;
    return { period, date };
}

function clearSalesReport(message = "") {
    salesRequestId++;
    salesReport = null;
    salesPage = 0;
    document.getElementById("report-content").hidden = true;
    document.getElementById("report-download").disabled = true;
    document.getElementById("report-load").disabled = false;
    document.getElementById("report-message").textContent = message;
}

function setReportPeriod() {
    const monthly = document.getElementById("report-period").value === "monthly";
    document.getElementById("report-day-field").hidden = monthly;
    document.getElementById("report-month-field").hidden = !monthly;
    document.getElementById("report-day").disabled = monthly;
    document.getElementById("report-day").required = !monthly;
    document.getElementById("report-month").disabled = !monthly;
    document.getElementById("report-month").required = monthly;
}

function reportMoney(value) {
    return "₹" + Number(value).toLocaleString("en-IN", {
        minimumFractionDigits: 2, maximumFractionDigits: 2
    });
}

function reportStatusClass(status) {
    if (status === "Completed" || status === "Paid") return "complete";
    if (status === "Cancelled") return "cancel";
    return "";
}

function renderReportOrders() {
    if (!salesReport) return;
    const rows = salesReport.orders;
    const pages = Math.max(1, Math.ceil(rows.length / SALES_PAGE_SIZE));
    salesPage = Math.min(Math.max(0, salesPage), pages - 1);
    const visible = rows.slice(salesPage * SALES_PAGE_SIZE, (salesPage + 1) * SALES_PAGE_SIZE);
    document.getElementById("report-orders-body").innerHTML = visible.length ? visible.map(order => `
        <tr>
            <td>${escapeHTML(order.orderId)}</td>
            <td>${escapeHTML(order.date)}</td>
            <td>${escapeHTML(order.table || "—")}</td>
            <td><span class="report-status ${reportStatusClass(order.status)}">${escapeHTML(order.status)}</span></td>
            <td>${escapeHTML(order.paymentMethod)}</td>
            <td><span class="report-status ${reportStatusClass(order.paymentStatus)}">${escapeHTML(order.paymentStatus)}</span></td>
            <td>${reportMoney(order.total)}</td>
        </tr>
    `).join("") : '<tr><td colspan="7">No orders in this period.</td></tr>';
    document.getElementById("report-order-count").textContent = rows.length + " orders";
    document.getElementById("report-page-label").textContent = "Page " + (salesPage + 1) + " of " + pages;
    document.getElementById("report-prev").disabled = salesPage === 0;
    document.getElementById("report-next").disabled = salesPage >= pages - 1;
}

function renderSalesReport() {
    const report = salesReport;
    if (!report) return;
    const s = report.summary;
    const stats = [
        ["Completed sales", reportMoney(s.completedSales), s.completedOrders + " completed orders"],
        ["Total order value", reportMoney(s.orderValue), "Excludes cancelled orders"],
        ["Total orders", s.totalOrders, "Includes cancelled orders"],
        ["Open / other orders", s.openOrders, reportMoney(s.openOrderValue) + " order value"],
        ["Cancelled orders", s.cancelledOrders, reportMoney(s.cancelledValue) + " excluded"],
        ["Completed orders", s.completedOrders, "Sales by original order date"]
    ];
    document.getElementById("report-summary").innerHTML = stats.map(([label, value, note]) => `
        <div class="report-stat"><span>${escapeHTML(label)}</span><strong>${escapeHTML(value)}</strong><small>${escapeHTML(note)}</small></div>
    `).join("");
    const payments = [
        ["Verified UPI", s.verifiedUPI],
        ["UPI verification pending", s.pendingUPI],
        ["Cash order value", s.cashOrderValue],
        ["Cashfree paid", s.cashfreePaid],
        ["Cashfree pending", s.cashfreePending],
        ["Other / not recorded", s.otherPaymentValue]
    ];
    document.getElementById("report-payment-grid").innerHTML = payments.map(([label, amount]) => `
        <div class="report-payment"><span>${escapeHTML(label)}</span><strong>${reportMoney(amount)}</strong></div>
    `).join("");
    document.getElementById("report-period-title").textContent = (report.period === "monthly" ? "Monthly report · " : "Daily report · ") + report.date;
    document.getElementById("report-generated").textContent = "Generated " + report.generatedAt + " IST";
    document.getElementById("report-daily-card").hidden = report.period !== "monthly";
    document.getElementById("report-daily-body").innerHTML = report.days.map(day => `
        <tr><td>${escapeHTML(day.date)}</td><td>${Number(day.totalOrders)}</td><td>${Number(day.completedOrders)}</td>
        <td>${reportMoney(day.completedSales)}</td><td>${reportMoney(day.orderValue)}</td><td>${Number(day.cancelledOrders)}</td></tr>
    `).join("");
    renderReportOrders();
    document.getElementById("report-content").hidden = false;
    document.getElementById("report-download").disabled = false;
    if (s.sandboxOrders) {
        document.getElementById("report-message").textContent =
            "Includes " + s.sandboxOrders + " Cashfree sandbox order(s). Test payments are not real receipts.";
        return;
    }
    document.getElementById("report-message").textContent = report.invalidDateCount
        ? "Warning: " + report.invalidDateCount + " order(s) for this cafe have missing or unrecognised dates and could not be assigned to a report."
        : "";
}

async function loadSalesReport() {
    if (currentRole !== "cafe" || !getToken()) return;
    const { period, date } = readReportFilters();
    clearSalesReport();
    if (!date) {
        document.getElementById("report-message").textContent = "Select a date or month.";
        return;
    }
    const request = salesRequestId;
    const token = getToken();
    const button = document.getElementById("report-load");
    const message = document.getElementById("report-message");
    button.disabled = true;
    message.textContent = "Loading report…";
    try {
        const response = await sendAdminGet({ action: "cafeGetSalesReport", token, period, date });
        if (request !== salesRequestId || token !== getToken()) return;
        const report = response.report;
        if (!report || report.period !== period || report.date !== date ||
            String(report.cafeId) !== String(getCafeId()) || !report.summary ||
            !Array.isArray(report.orders) || !Array.isArray(report.days)) {
            throw new Error("Report unavailable. Check that the updated backend is deployed.");
        }
        salesReport = report;
        renderSalesReport();
    } catch (error) {
        if (request === salesRequestId) {
            clearSalesReport(error.message || "Report could not be loaded.");
        }
    } finally {
        if (request === salesRequestId) button.disabled = false;
    }
}

function attachSalesReport() {
    const form = document.getElementById("sales-report-form");
    if (!form) return;
    const today = indiaToday();
    const day = document.getElementById("report-day");
    const month = document.getElementById("report-month");
    day.value = today;
    month.value = today.slice(0, 7);
    setReportPeriod();
    form.addEventListener("submit", event => {
        event.preventDefault();
        loadSalesReport();
    });
    document.getElementById("report-period").addEventListener("change", () => {
        setReportPeriod();
        clearSalesReport("Select View Report to load the selected period.");
    });
    [day, month].forEach(input => input.addEventListener("change", () => {
        clearSalesReport("Select View Report to load the selected period.");
    }));
    document.getElementById("report-prev").addEventListener("click", () => { salesPage--; renderReportOrders(); });
    document.getElementById("report-next").addEventListener("click", () => { salesPage++; renderReportOrders(); });
    document.getElementById("report-download").addEventListener("click", downloadSalesReport);
}


// ==========================================
// EXCEL (.XLSX) EXPORT — NO EXTERNAL SERVICE
// Generates a standard OOXML ZIP with inline text cells (never formulas).
// ==========================================

function excelXml(value) {
    return String(value ?? "")
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
        .replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"})[c]);
}

function excelColumn(index) {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
        name = String.fromCharCode(65 + (n - 1) % 26) + name;
    }
    return name;
}

function excelAmount(value) {
    return { value: Number(value), style: 2 };
}

function excelWorksheet(rows, widths) {
    if (rows.length > 1048576) throw new Error("Report exceeds Excel's row limit.");
    const xmlRows = rows.map((row, ri) => {
        const cells = row.map((entry, ci) => {
            const ref = excelColumn(ci) + (ri + 1);
            const isStyled = entry && typeof entry === "object" && Object.prototype.hasOwnProperty.call(entry, "value");
            const value = isStyled ? entry.value : entry;
            const style = ri === 0 ? 1 : (isStyled ? entry.style : 0);
            if (value === null || value === undefined) return "";
            if (typeof value === "number") {
                if (!Number.isFinite(value)) throw new Error("Invalid numeric value in report.");
                return '<c r="' + ref + '" s="' + style + '"><v>' + value + '</v></c>';
            }
            // Excel inline strings are text even if they begin with =, +, - or @.
            const safe = String(value).slice(0, 32767);
            return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + excelXml(safe) + '</t></is></c>';
        }).join("");
        return '<row r="' + (ri + 1) + '">' + cells + '</row>';
    }).join("");
    const cols = widths.map((width, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + width + '" customWidth="1"/>').join("");
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' +
        '<cols>' + cols + '</cols><sheetData>' + xmlRows + '</sheetData></worksheet>';
}

function zipStoreFiles(files) {
    const encoder = new TextEncoder();
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ ((c & 1) ? 0xEDB88320 : 0);
        crcTable[n] = c >>> 0;
    }
    function crc32(bytes) {
        let crc = 0xFFFFFFFF;
        for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    const localParts = [], centralParts = [];
    let offset = 0, centralLength = 0;
    for (const [name, value] of Object.entries(files)) {
        const path = encoder.encode(name);
        const data = encoder.encode(value);
        const crc = crc32(data);
        if (data.length > 0xFFFFFFFF || offset + 30 + path.length + data.length > 0xFFFFFFFF) {
            throw new Error("Excel report is too large.");
        }
        const local = new Uint8Array(30 + path.length);
        const l = new DataView(local.buffer);
        l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true);
        l.setUint16(6, 0x0800, true); l.setUint16(12, 0x0021, true);
        l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true);
        l.setUint16(26, path.length, true); local.set(path, 30);
        localParts.push(local, data);

        const central = new Uint8Array(46 + path.length);
        const c = new DataView(central.buffer);
        c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
        c.setUint16(8, 0x0800, true); c.setUint16(14, 0x0021, true);
        c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
        c.setUint16(28, path.length, true); c.setUint32(42, offset, true); central.set(path, 46);
        centralParts.push(central);
        centralLength += central.length;
        offset += local.length + data.length;
    }
    if (offset + centralLength + 22 > 0xFFFFFFFF) throw new Error("Excel report is too large.");
    const end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, centralParts.length, true); e.setUint16(10, centralParts.length, true);
    e.setUint32(12, centralLength, true); e.setUint32(16, offset, true);
    const output = new Uint8Array(offset + centralLength + end.length);
    let pos = 0;
    [...localParts, ...centralParts, end].forEach(part => { output.set(part, pos); pos += part.length; });
    return output;
}

function buildSalesWorkbook(report) {
    const s = report.summary;
    const summaryRows = [
        ["Metric", "Value", "Definition"],
        ["Cafe", report.cafeName, report.cafeId],
        ["Period", report.period, report.date],
        ["Generated (IST)", report.generatedAt, report.timezone],
        ["Completed sales (INR)", excelAmount(s.completedSales), "Completed order value by order placement date"],
        ["Total order value (INR)", excelAmount(s.orderValue), "Non-cancelled orders; not confirmed receipts"],
        ["Total orders", s.totalOrders, "Includes cancelled orders"],
        ["Completed orders", s.completedOrders, ""],
        ["Open / other orders", s.openOrders, "Non-cancelled, not completed"],
        ["Open order value (INR)", excelAmount(s.openOrderValue), ""],
        ["Cancelled orders", s.cancelledOrders, "Excluded from sales and payment totals"],
        ["Cancelled value (INR)", excelAmount(s.cancelledValue), ""],
        ["Verified UPI (INR)", excelAmount(s.verifiedUPI), "Non-cancelled orders manually marked Paid; not a bank statement"],
        ["Pending UPI (INR)", excelAmount(s.pendingUPI), "Awaiting cafe verification"],
        ["Cash order value (INR)", excelAmount(s.cashOrderValue), "Cash receipts not verified by the system"],
        ["Cashfree paid (INR)", excelAmount(s.cashfreePaid), "Excludes cancelled orders. Includes test payments if present."],
        ["Cashfree pending (INR)", excelAmount(s.cashfreePending), "Excludes cancelled orders"],
        ["Cashfree sandbox orders", s.sandboxOrders, "Test orders included in this report are not real receipts."],
        ["Other payment value (INR)", excelAmount(s.otherPaymentValue), "Missing or unrecognised payment records"],
        ["Orders with invalid dates", report.invalidDateCount, "Across this cafe; excluded because date cannot be assigned"]
    ];
    const orderRows = [["Order ID", "Order date (IST)", "Table", "Items", "Quantity", "Order status", "Payment method", "Payment status", "Amount (INR)"],
        ...report.orders.map(order => [
            order.orderId, order.date, order.table, order.items, order.quantity, order.status,
            order.paymentMethod, order.paymentStatus, excelAmount(order.total)
        ])];
    const dayRows = [["Date", "Orders", "Completed orders", "Completed sales (INR)", "Total order value (INR)", "Open orders", "Cancelled orders", "Verified UPI (INR)", "Pending UPI (INR)", "Cash order value (INR)", "Other payment value (INR)", "Cancelled value (INR)", "Cashfree paid (INR)", "Cashfree pending (INR)", "Sandbox orders"],
        ...report.days.map(day => [
            day.date, day.totalOrders, day.completedOrders, excelAmount(day.completedSales), excelAmount(day.orderValue),
            day.openOrders, day.cancelledOrders, excelAmount(day.verifiedUPI), excelAmount(day.pendingUPI),
            excelAmount(day.cashOrderValue), excelAmount(day.otherPaymentValue), excelAmount(day.cancelledValue),
            excelAmount(day.cashfreePaid), excelAmount(day.cashfreePending), day.sandboxOrders
        ])];
    const ns = "http://schemas.openxmlformats.org";
    const rel = ns + "/package/2006/relationships";
    const officeRel = ns + "/officeDocument/2006/relationships";
    const main = ns + "/spreadsheetml/2006/main";
    const ct = ns + "/package/2006/content-types";
    const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
    const files = {
        "[Content_Types].xml": declaration + '<Types xmlns="' + ct + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            [1,2,3].map(i => '<Override PartName="/xl/worksheets/sheet' + i + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("") +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
        "_rels/.rels": declaration + '<Relationships xmlns="' + rel + '"><Relationship Id="rId1" Type="' + officeRel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": declaration + '<workbook xmlns="' + main + '" xmlns:r="' + officeRel + '"><bookViews><workbookView/></bookViews><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Orders" sheetId="2" r:id="rId2"/><sheet name="Daily Breakdown" sheetId="3" r:id="rId3"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": declaration + '<Relationships xmlns="' + rel + '">' +
            [1,2,3].map(i => '<Relationship Id="rId' + i + '" Type="' + officeRel + '/worksheet" Target="worksheets/sheet' + i + '.xml"/>').join("") +
            '<Relationship Id="rId4" Type="' + officeRel + '/styles" Target="styles.xml"/></Relationships>',
        "xl/styles.xml": declaration + '<styleSheet xmlns="' + main + '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF844222"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
        "xl/worksheets/sheet1.xml": excelWorksheet(summaryRows, [34, 27, 78]),
        "xl/worksheets/sheet2.xml": excelWorksheet(orderRows, [38, 25, 12, 55, 12, 19, 20, 26, 18]),
        "xl/worksheets/sheet3.xml": excelWorksheet(dayRows, [15, 12, 21, 25, 26, 15, 19, 22, 22, 24, 25, 24, 24, 27, 20])
    };
    return zipStoreFiles(files);
}

function downloadSalesReport() {
    if (currentRole !== "cafe" || !getToken() || !salesReport) return;
    const filter = readReportFilters();
    if (filter.period !== salesReport.period || filter.date !== salesReport.date ||
        String(salesReport.cafeId) !== String(getCafeId())) return;
    try {
        const bytes = buildSalesWorkbook(salesReport);
        const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        const cafeId = String(salesReport.cafeId).replace(/[^a-zA-Z0-9_-]/g, "_");
        link.download = "TableTap-" + cafeId + "-" + salesReport.period + "-" + salesReport.date + ".xlsx";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
        document.getElementById("report-message").textContent = error.message || "Excel export failed.";
    }
}


// ==========================================
// CAFE OWNER CHANGE PASSWORD
// ==========================================
let passwordChangeBusy = false;

function resetPasswordForm() {
    const form = document.getElementById("change-password-form");
    if (!form || passwordChangeBusy) return;
    form.reset();
    form.querySelectorAll("[data-password-target]").forEach(button => {
        const input = document.getElementById(button.dataset.passwordTarget);
        input.type = "password";
        button.textContent = "Show";
        button.setAttribute("aria-pressed", "false");
    });
    document.getElementById("password-message").textContent = "";
}

function attachChangePasswordForm() {
    const form = document.getElementById("change-password-form");
    if (!form) return;
    form.querySelectorAll("[data-password-target]").forEach(button => {
        button.addEventListener("click", () => {
            const input = document.getElementById(button.dataset.passwordTarget);
            const show = input.type === "password";
            input.type = show ? "text" : "password";
            button.textContent = show ? "Hide" : "Show";
            button.setAttribute("aria-pressed", String(show));
        });
    });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (currentRole !== "cafe" || !getToken() || passwordChangeBusy) return;
        const currentPassword = document.getElementById("current-password").value;
        const newPassword = document.getElementById("new-password").value;
        const confirmPassword = document.getElementById("confirm-password").value;
        const message = document.getElementById("password-message");
        const button = document.getElementById("password-submit");
        if (!currentPassword || newPassword.length < 12 || newPassword.length > 128 || !newPassword.trim()) {
            message.textContent = "Enter the current password and a new password of 12–128 characters.";
            return;
        }
        if (newPassword !== confirmPassword) { message.textContent = "New passwords do not match."; return; }
        if (currentPassword === newPassword) { message.textContent = "Choose a different password."; return; }
        if (!confirm("Change your password and sign this cafe out on all devices?")) return;
        passwordChangeBusy = true;
        button.disabled = true;
        message.textContent = "Updating password…";
        try {
            const response = await sendAdminRequest({
                action: "cafeChangePassword", token: getToken(), currentPassword, newPassword, confirmPassword
            });
            // Server revokes every old cafe session. Do not keep passwords or session data.
            stopAutoOrderRefresh();
            closeOrderBill();
            clearSalesReport();
            sessionStorage.removeItem(SESSION_KEY);
            currentSession = null;
            currentRole = null;
            currentCafe = null;
            adminMenuCache = [];
            adminOrdersCache = [];
            form.reset();
            alert(response.message || "Password changed. Sign in again.");
            location.reload();
        } catch (error) {
            message.textContent = error.message || "Password change could not be confirmed. If your session expired, try signing in again.";
            document.getElementById("current-password").value = "";
        } finally {
            passwordChangeBusy = false;
            button.disabled = false;
        }
    });
}


// ==========================================
// SUBSCRIPTION MANAGEMENT
// ==========================================
let subscriptionCafeId = "";
let subscriptionSaveBusy = false;
let ownerSubscriptionBusy = false;

function subscriptionBadgeClass(status) {
    if (status === "Active") return "sub-active";
    if (status === "Expired" || status === "Invalid dates") return "sub-expired";
    return "sub-warning";
}

function subscriptionDescription(subscription) {
    if (!subscription) return "Subscription status unavailable.";
    const start = subscription.startDate || "—";
    const expiry = subscription.expiryDate || "—";
    if (subscription.status === "Active") {
        const days = Number(subscription.remainingDays);
        return "Start: " + start + " · Expiry: " + expiry + " · " +
            (days === 0 ? "Expires today (IST)" : days + " day(s) remaining") +
            (subscription.orderingAvailable ? "" : " · Account ordering disabled");
    }
    if (subscription.status === "Expired") {
        return "Expired on " + expiry + ". New online orders are unavailable. Existing orders and reports remain accessible to active accounts.";
    }
    if (subscription.status === "Scheduled") return "Starts " + start + " · Expires " + expiry + ". Ordering is not available yet.";
    if (subscription.status === "Not configured") return "Subscription dates are not configured. Online ordering is unavailable. Contact Master Admin.";
    return "Subscription dates need correction. Contact Master Admin.";
}

function renderMasterSubscription(subscription) {
    if (!subscription) return '<span class="subscription-badge sub-warning">Unavailable</span>';
    const status = subscription.status;
    const dates = subscription.startDate && subscription.expiryDate
        ? escapeHTML(subscription.startDate) + " → " + escapeHTML(subscription.expiryDate) : "Dates not set";
    const remaining = status === "Active"
        ? (Number(subscription.remainingDays) === 0 ? "Expires today" : Number(subscription.remainingDays) + " day(s) remaining")
        : status === "Expired" ? "Ordering stopped" : status === "Scheduled" ? "Not started" :
            status === "Not configured" ? "Legacy account — set dates" : "Check dates";
    return '<span class="subscription-badge ' + subscriptionBadgeClass(status) + '">' + escapeHTML(status) +
        '</span><span class="subscription-dates">' + dates + '</span><span class="subscription-dates">' +
        escapeHTML(remaining) + '</span>';
}

async function loadOwnerSubscription() {
    if (currentRole !== "cafe" || !getToken() || ownerSubscriptionBusy) return;
    const card = document.getElementById("owner-subscription-card");
    if (!card) return;
    const status = document.getElementById("owner-subscription-status");
    const detail = document.getElementById("owner-subscription-detail");
    const button = document.getElementById("owner-subscription-refresh");
    card.hidden = false;
    ownerSubscriptionBusy = true;
    button.disabled = true;
    status.textContent = "Checking";
    status.className = "subscription-badge sub-warning";
    detail.textContent = "Checking subscription…";
    const token = getToken();
    try {
        const result = await sendAdminGet({ action: "cafeGetProfile", token });
        if (token !== getToken() || currentRole !== "cafe") return;
        const data = result.cafe?.subscription;
        if (!data) throw new Error("Subscription information unavailable. Check the backend update.");
        currentCafe = {
    ...currentCafe,
    ...result.cafe
};

if (currentSession) {

    currentSession.cafe = currentCafe;

    sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify(currentSession)
    );

}
        status.textContent = data.status;
        status.className = "subscription-badge " + subscriptionBadgeClass(data.status);
        detail.textContent = (currentCafe.plan ? currentCafe.plan + " · " : "") + subscriptionDescription(data);
    } catch (error) {
        status.textContent = "Unavailable";
        detail.textContent = "Could not check subscription. Select Refresh.";
    } finally {
        ownerSubscriptionBusy = false;
        button.disabled = false;
    }
}

function openSubscriptionDialog(cafeId) {
    if (currentRole !== "master" || subscriptionSaveBusy) return;
    const cafe = adminCafesCache.find(item => String(item.cafeId) === String(cafeId));
    if (!cafe) return;
    const dialog = document.getElementById("subscription-dialog");
    const subscription = cafe.subscription;
    const today = subscription?.today || indiaToday();
    subscriptionCafeId = String(cafeId);
    document.getElementById("subscription-dialog-cafe").textContent = cafe.cafeName + " · " + cafe.cafeId;
    document.getElementById("subscription-current").textContent = subscriptionDescription(subscription);
    const newTerm = !subscription || ["Expired", "Not configured", "Invalid dates"].includes(subscription.status);
    document.getElementById("subscription-start").value = newTerm ? today : subscription.startDate;
    document.getElementById("subscription-expiry").value = newTerm ? "" : subscription.expiryDate;
    document.getElementById("subscription-message").textContent = "";
    if (!dialog.open) dialog.showModal();
}

function attachSubscriptionControls() {
    document.getElementById("owner-subscription-refresh")?.addEventListener("click", loadOwnerSubscription);
    const dialog = document.getElementById("subscription-dialog");
    const form = document.getElementById("subscription-form");
    if (!dialog || !form) return;
    const close = document.getElementById("subscription-close");
    const button = document.getElementById("subscription-save");
    close.addEventListener("click", () => { if (!subscriptionSaveBusy) dialog.close(); });
    dialog.addEventListener("cancel", event => { if (subscriptionSaveBusy) event.preventDefault(); });
    dialog.addEventListener("close", () => { subscriptionCafeId = ""; });
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (currentRole !== "master" || !getToken() || !subscriptionCafeId || subscriptionSaveBusy) return;
        const startDate = document.getElementById("subscription-start").value;
        const expiryDate = document.getElementById("subscription-expiry").value;
        const message = document.getElementById("subscription-message");
        if (!startDate || !expiryDate || expiryDate < startDate) {
            message.textContent = "Choose valid dates. Expiry cannot be before start.";
            return;
        }
        if (!confirm("Save subscription dates for " + subscriptionCafeId + "? New orders are allowed only during a valid term for an Active account.")) return;
        subscriptionSaveBusy = true;
        button.disabled = true;
        close.disabled = true;
        message.textContent = "Saving subscription…";
        try {
            await sendAdminRequest({action: "masterSetSubscription", token: getToken(), cafeId: subscriptionCafeId, startDate, expiryDate});
            dialog.close();
            await loadMasterDashboard();
        } catch (error) {
            message.textContent = error.message || "Subscription update could not be confirmed. Refresh before retrying.";
        } finally {
            subscriptionSaveBusy = false;
            button.disabled = false;
            close.disabled = false;
        }
    });
}

// ==========================================
// AUTOMATIC SUBSCRIPTION RENEWAL
// ==========================================

let renewalData = null;
let renewalBusy = false;
let renewalNotice = "";

// RENEWAL API

async function renewalRequest(action, payload) {

    const token = getToken();

    if (!token || currentRole !== "cafe") {
        throw new Error("Please login as Cafe Owner.");
    }

    const response = await fetch(
        "/api/renewal/" + action,
        {
            method: payload ? "POST" : "GET",

            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token
            },

            body: payload
                ? JSON.stringify(payload)
                : undefined
        }
    );

    const result = await response.json();

    if (
        token !== getToken() ||
        currentRole !== "cafe"
    ) {

        throw new Error("Session changed.");
    }

    if (!response.ok || !result.ok) {

        throw new Error(
            result.error || "Renewal request failed."
        );
    }

    return result;
}

// CREATE RENEWAL PANEL

function getRenewalPanel() {
    return document.querySelector("#renewal-section #renewal-panel");
}

// CREATE BUTTON

function renewalButton(text, action, disabled = false) {

    const button = document.createElement("button");

    button.type = "button";

    button.className = "primary-button";

    button.textContent = text;

    button.disabled = disabled;

    button.onclick = action;

    button.style.marginTop = "12px";

    return button;
}

// RENDER RENEWAL PLANS

function renderRenewalPlans() {

    if (currentRole !== "cafe") return;

    const panel = getRenewalPanel();

    if (!panel) return;

    panel.replaceChildren();

    const heading = document.createElement("h2");

    heading.textContent = "Renew Your Plan";

    panel.appendChild(heading);

    const description = document.createElement("p");

    description.textContent =
        "Select a plan to extend your TableTap subscription.";

    panel.appendChild(description);

    if (renewalData?.cafe?.planExpiryDate) {

        const expiry = document.createElement("p");

        const date = new Date(
            renewalData.cafe.planExpiryDate
        );

        expiry.textContent =
            "Current validity: " +
            date.toLocaleString("en-IN", {
                timeZone: "Asia/Kolkata"
            });

        panel.appendChild(expiry);
    }

    const notice = document.createElement("p");

    notice.setAttribute("role", "status");

    notice.textContent = renewalNotice ||
        (
            renewalBusy
                ? "Please wait..."
                : "Cashfree Sandbox - Test payments only."
        );

    notice.style.marginTop = "10px";

    panel.appendChild(notice);

    if (!renewalData) {

        panel.append(
            renewalButton(
                "Refresh Plans",
                () => loadRenewalPlans(),
                renewalBusy
            )
        );

        return;
    }

    // RESUME EXISTING PAYMENT

    if (renewalData.pending) {

        const pending = renewalData.pending;

        const message = document.createElement("p");

        message.textContent =
            "Pending renewal: " +
            pending.planName +
            " — ₹" + pending.amount;

        panel.appendChild(message);

        panel.append(

            renewalButton(
                "Resume Payment",
                () => runRenewal(pending.planId),
                renewalBusy || !renewalData.canRenew
            ),

            renewalButton(
                "Check Payment Status",
                () => runRenewal(
                    null,
                    pending.subscriptionPaymentId
                ),
                renewalBusy
            )

        );

        return;
    }

    const grid = document.createElement("div");

    grid.style.cssText = `
        display:grid;
        grid-template-columns:
            repeat(auto-fit,minmax(170px,1fr));
        gap:16px;
        margin-top:20px;
    `;

    renewalData.plans.forEach(plan => {

        const card = document.createElement("div");

        card.style.cssText = `
            border:1px solid #eceef1;
            border-radius:14px;
            padding:22px;
        `;

        const name = document.createElement("h3");

        name.textContent = plan.name;

        const price = document.createElement("h2");

        price.textContent = "₹" + plan.price;

        price.style.margin = "12px 0";

        const duration = document.createElement("p");

        duration.textContent =
            plan.durationDays + " Days Validity";

        card.append(
            name,
            price,
            duration
        );

        card.appendChild(

            renewalButton(
                "Renew Now",
                () => {

                    if (confirm(
                        "Renew with " + plan.name +
                        " for ₹" + plan.price +
                        " (" + plan.durationDays +
                        " days)? Test payment only."
                    )) {

                        runRenewal(plan.id);
                    }
                },
                renewalBusy || !renewalData.canRenew
            )

        );

        grid.appendChild(card);
    });

    panel.appendChild(grid);
}

// LOAD PLANS AND CHECK PENDING PAYMENTS

async function loadRenewalPlans() {

    if (
        currentRole !== "cafe" ||
        !getToken() ||
        renewalBusy
    ) {
        return;
    }

    renewalBusy = true;
    renewalNotice = "Loading renewal plans...";

    renderRenewalPlans();

    try {

        renewalData = await renewalRequest("plans");

        renewalNotice = "";

        if (renewalData.pending) {

            const result = await renewalRequest(
                "verify",
                {
                    subscriptionPaymentId:
                        renewalData.pending.subscriptionPaymentId
                }
            );

            if (result.renewalApplied) {

                renewalNotice =
                    "✓ Test payment verified. Plan renewed.";

                await loadOwnerSubscription();
            }

            renewalData = await renewalRequest("plans");
        }

    } catch (error) {

        renewalNotice = error.message;

    } finally {

        renewalBusy = false;

        renderRenewalPlans();
    }
}

// START OR VERIFY RENEWAL PAYMENT

async function runRenewal(planId, existingPaymentId) {

    if (
        renewalBusy ||
        currentRole !== "cafe" ||
        !getToken()
    ) {
        return;
    }

    renewalBusy = true;

    renewalNotice = "Processing renewal...";

    renderRenewalPlans();

    let paymentId = existingPaymentId;

    try {

        if (planId) {

            const checkout = await renewalRequest(
                "checkout",
                { planId }
            );

            paymentId =
                checkout.subscriptionPaymentId;

            if (checkout.paymentSessionId) {

                if (typeof Cashfree !== "function") {

                    throw new Error(
                        "Cashfree SDK not loaded."
                    );
                }

                const cashfree = Cashfree({
                    mode: "sandbox"
                });

                await cashfree.checkout({

                    paymentSessionId:
                        checkout.paymentSessionId,

                    redirectTarget: "_modal"
                });
            }
        }

    } catch (error) {

        renewalNotice = error.message;
    }

    try {

        if (paymentId) {

            const result = await renewalRequest(
                "verify",
                {
                    subscriptionPaymentId: paymentId
                }
            );

            if (result.renewalApplied) {

                renewalNotice =
                    "✓ Test payment verified! Plan extended successfully.";

                await loadOwnerSubscription();

            } else if (
                result.paymentStatus === "Failed"
            ) {

                renewalNotice =
                    "Previous payment expired or failed. You can choose a plan again.";

            } else {

                renewalNotice =
                    "Payment is not confirmed yet. Check payment status.";
            }
        }

        renewalData = await renewalRequest("plans");

    } catch (error) {

        renewalNotice =
            "Verification pending: " + error.message;

    } finally {

        renewalBusy = false;

        renderRenewalPlans();
    }
}
// ==========================================
// MASTER ADMIN - RENEWAL MANAGEMENT
// ==========================================

let masterRenewalPage = 1;

async function masterRenewalRequest(
    endpoint,
    method = "GET",
    body
) {

    const token = getToken();

    if (currentRole !== "master" || !token) {

        throw new Error("Master Admin login required.");
    }

    const response = await fetch(
        "/api/master/" + endpoint,
        {
            method,

            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token
            },

            body: body
                ? JSON.stringify(body)
                : undefined
        }
    );

    const result = await response.json();

    if (
        token !== getToken() ||
        currentRole !== "master"
    ) {

        throw new Error("Session changed.");
    }

    if (!response.ok || !result.ok) {

        throw new Error(
            result.error ||
            result.message ||
            "Request failed."
        );
    }

    return result;
}

function renewalDate(value) {

    if (!value) return "—";

    return new Date(value).toLocaleString(
        "en-IN",
        { timeZone: "Asia/Kolkata" }
    );
}

function renewalMoney(value) {

    return Number(value || 0).toLocaleString(
        "en-IN",
        {
            style: "currency",
            currency: "INR"
        }
    );
}

async function loadMasterRenewals(page = 1) {

    if (currentRole !== "master") return;

    const root = document.getElementById(
        "tt-master-root"
    );

    if (!root) return;

    let panel = document.getElementById(
        "tt-master-renewals"
    );

    if (!panel) {

        panel = document.createElement("div");

        panel.id = "tt-master-renewals";

        panel.className = "tt-master-card";

        root.appendChild(panel);
    }

    panel.textContent = "Loading renewal payments...";

    try {

        const data = await masterRenewalRequest(
            "renewals?page=" + encodeURIComponent(page)
        );

        masterRenewalPage = data.page;

        panel.innerHTML = `

            <div style="
                display:flex;
                justify-content:space-between;
                align-items:center;
                flex-wrap:wrap;
                gap:15px;
            ">

                <h2>Subscription Renewal Management</h2>

                <button
                    class="tt-master-button secondary"
                    id="tt-renewal-refresh">
                    Refresh
                </button>

            </div>

            <div class="tt-master-stats"
                style="margin:20px 0;">

                <div class="tt-master-stat">
                    <span>Live Gross Collection</span>
                    <h2>${escapeHTML(
                        renewalMoney(
                            data.summary.live_collection
                        )
                    )}</h2>
                </div>

                <div class="tt-master-stat">
                    <span>Sandbox Test Collection</span>
                    <h2>${escapeHTML(
                        renewalMoney(
                            data.summary.sandbox_collection
                        )
                    )}</h2>
                </div>

                <div class="tt-master-stat">
                    <span>Pending Payments</span>
                    <h2>${escapeHTML(
                        data.summary.pending
                    )}</h2>
                </div>

                <div class="tt-master-stat">
                    <span>Total Renewal Records</span>
                    <h2>${escapeHTML(
                        data.summary.total
                    )}</h2>
                </div>

            </div>

            <h2>Manage Plan Pricing</h2>

            <div style="
                display:grid;
                grid-template-columns:
                    repeat(auto-fit,minmax(190px,1fr));
                gap:16px;
                margin:20px 0;
            ">

                ${data.plans.map(plan => `

                    <div style="
                        border:1px solid #eee;
                        padding:20px;
                        border-radius:12px;
                    ">

                        <h3>${escapeHTML(
                            plan.plan_name
                        )}</h3>

                        <p>${escapeHTML(
                            plan.duration_days
                        )} Days Validity</p>

                        <label>Price (₹)</label>

                        <input
                            type="number"
                            min="1"
                            step="0.01"
                            id="tt-renewal-price-${Number(plan.id)}"
                            value="${escapeHTML(plan.price)}"
                            style="
                                width:100%;
                                padding:10px;
                                margin:10px 0;
                            "
                        >

                        <button
                            class="tt-master-button"
                            data-renewal-plan="${Number(plan.id)}"
                        >

                            Save Price

                        </button>

                    </div>

                `).join("")}

            </div>

            <h2>Renewal Payment History</h2>

            <div class="tt-master-table-wrap">

                <table class="tt-master-table">

                    <thead>

                        <tr>
                            <th>Cafe</th>
                            <th>Plan</th>
                            <th>Amount</th>
                            <th>Payment Status</th>
                            <th>Environment</th>
                            <th>Renewed</th>
                            <th>Payment Date</th>
                            <th>New Expiry</th>
                        </tr>

                    </thead>

                    <tbody>

                        ${data.payments.map(p => `

                            <tr>

                                <td>
                                    ${escapeHTML(p.cafe_name)}
                                    (${escapeHTML(p.cafe_id)})
                                </td>

                                <td>
                                    ${escapeHTML(p.plan_name)}
                                </td>

                                <td>
                                    ${escapeHTML(
                                        renewalMoney(p.amount)
                                    )}
                                </td>

                                <td>
                                    ${escapeHTML(p.payment_status)}
                                </td>

                                <td>
                                    ${escapeHTML(
                                        p.gateway_environment
                                        || "Unknown"
                                    )}
                                </td>

                                <td>
                                    ${p.renewal_applied
                                        ? "Yes"
                                        : "No"}
                                </td>

                                <td>
                                    ${escapeHTML(
                                        renewalDate(p.paid_at)
                                    )}
                                </td>

                                <td>
                                    ${escapeHTML(
                                        renewalDate(
                                            p.new_expiry_date
                                        )
                                    )}
                                </td>

                            </tr>

                        `).join("") || `
                            <tr>
                                <td colspan="8">
                                    No renewal payments found.
                                </td>
                            </tr>
                        `}

                    </tbody>

                </table>

            </div>

            <div style="
                display:flex;
                align-items:center;
                gap:12px;
                margin-top:20px;
            ">

                <button
                    class="tt-master-button secondary"
                    id="tt-renewal-previous"
                    ${data.page <= 1 ? "disabled" : ""}
                >

                    Previous

                </button>

                <span>
                    Page ${Number(data.page)}
                    of ${Number(data.totalPages)}
                </span>

                <button
                    class="tt-master-button secondary"
                    id="tt-renewal-next"
                    ${data.page >= data.totalPages
                        ? "disabled"
                        : ""}
                >

                    Next

                </button>

            </div>
        `;

        document.getElementById(
            "tt-renewal-refresh"
        ).onclick = () => loadMasterRenewals(1);

        document.getElementById(
            "tt-renewal-previous"
        ).onclick = () => loadMasterRenewals(page - 1);

        document.getElementById(
            "tt-renewal-next"
        ).onclick = () => loadMasterRenewals(page + 1);

        panel.querySelectorAll("[data-renewal-plan]")
            .forEach(button => {

                button.onclick = () => saveMasterRenewalPrice(
                    Number(button.dataset.renewalPlan),
                    button
                );
            });

    } catch (error) {

        panel.textContent =
            "Renewal data unavailable: " + error.message;
    }
}

async function saveMasterRenewalPrice(planId, button) {

    if (currentRole !== "master") return;

    const input = document.getElementById(
        "tt-renewal-price-" + planId
    );

    const price = input.value.trim();

    if (
        !/^\d+(\.\d{1,2})?$/.test(price) ||
        Number(price) < 1
    ) {

        alert("Enter valid price.");

        return;
    }

    if (!confirm("Update plan price to ₹" + price + "?")) {
        return;
    }

    button.disabled = true;

    try {

        const result = await masterRenewalRequest(

            "renewal-plans/" + planId,

            "PATCH",

            { price }

        );

        alert(result.message);

        await loadMasterRenewals(masterRenewalPage);

    } catch (error) {

        alert(error.message);

    } finally {

        button.disabled = false;
    }
}