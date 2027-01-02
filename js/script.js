// ======================================
// TABLETAP - DIGITAL MENU SYSTEM
// AUTOMATIC STOCK REFRESH VERSION
// ======================================

const API_URL = "/api/public";

const PROFILE_KEY = "tabletap_cafe_profile";
const CAFE_ID = new URLSearchParams(location.search).get("cafe") || "C001";

const ORDERS_KEY = "tabletap_orders_" + CAFE_ID;
const PENDING_KEY = "tabletap_pending_" + CAFE_ID;
const CURRENT_ORDER_KEY = "tabletap_current_order_id_" + CAFE_ID;

let paymentSettings = null;
let orderingAvailable = false;
let checkingOrderingAvailability = false;
let orderingAvailabilityMessage = "Checking online ordering…";

let isPlacingOrder = false;
let trackingInterval = null;
let isCheckingOrderStatus = false;

// ======================================
// DEFAULT MENU
// ======================================

const defaultMenu = [
    {
        id: 1,
        name: "Margherita Pizza",
        category: "Pizza",
        price: 199,
        description: "Classic cheese pizza with fresh basil.",
        image: "https://images.unsplash.com/photo-1579751626657-72bc17010498?w=600"
    },
    {
        id: 2,
        name: "Farmhouse Pizza",
        category: "Pizza",
        price: 299,
        description: "Loaded with fresh vegetables and cheese.",
        image: "https://images.unsplash.com/photo-1571407970349-bc81e7e96d47?w=600"
    },
    {
        id: 3,
        name: "Classic Burger",
        category: "Burger",
        price: 149,
        description: "Crispy patty with fresh lettuce and sauce.",
        image: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=600"
    },
    {
        id: 4,
        name: "Cheese Burger",
        category: "Burger",
        price: 179,
        description: "Delicious burger with extra cheese.",
        image: "https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=600"
    },
    {
        id: 5,
        name: "Cold Coffee",
        category: "Drinks",
        price: 99,
        description: "Chilled creamy coffee.",
        image: "https://images.unsplash.com/photo-1461023058943-07fcbe16d735?w=600"
    },
    {
        id: 6,
        name: "Chocolate Shake",
        category: "Drinks",
        price: 129,
        description: "Rich chocolate milkshake.",
        image: "https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=600"
    },
    {
        id: 7,
        name: "Chocolate Cake",
        category: "Dessert",
        price: 119,
        description: "Soft and delicious chocolate cake.",
        image: "https://images.unsplash.com/photo-1578985545062-69928b1d9587?w=600"
    },
    {
        id: 8,
        name: "Brownie",
        category: "Dessert",
        price: 89,
        description: "Warm chocolate brownie.",
        image: "https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=600"
    }
];

// ======================================
// APP DATA
// ======================================

let menuItems = [];
let cart = [];
let selectedCategory = "All";

// ======================================
// HELPER FUNCTIONS
// ======================================

function normalizeText(value) {
    return String(value ?? "").trim().toLowerCase();
}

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

        return ["https:", "http:"].includes(url.protocol)
            && !url.username
            && !url.password
            ? url.href
            : "";

    } catch (_) {
        return "";
    }
}

// ======================================
// IMAGE MANAGEMENT
// ======================================

const customerImageLoader = TTImages.createLoader(
    () => ({ cafeId: CAFE_ID }),

    async (refs, context) => {

        const params = new URLSearchParams({
            action: "getCafeImages",
            cafeId: context.cafeId,
            refs: refs.join(",")
        });

        const response = await fetch(
            API_URL + "?" + params.toString(),
            { referrerPolicy: "no-referrer" }
        );

        if (!response.ok) {
            throw new Error("Image request failed.");
        }

        const result = await response.json();

        if (!result.ok) {
            throw new Error("Image loading unavailable.");
        }

        return result;
    }
);

function readLocalArray(key) {

    try {

        const value = JSON.parse(
            localStorage.getItem(key) || "[]"
        );

        return Array.isArray(value) ? value : [];

    } catch (error) {

        console.error("Local storage read error:", key, error);

        return [];
    }
}

// ======================================
// CAFE PROFILE
// ======================================

function loadCafeProfile() {

    try {

        const savedProfile = localStorage.getItem(PROFILE_KEY);

        if (!savedProfile) return;

        const profile = JSON.parse(savedProfile);

        const cafeName = document.getElementById("customer-cafe-name");
        const cafePhone = document.getElementById("customer-cafe-phone");
        const cafeAddress = document.getElementById("customer-cafe-address");

        if (cafeName && profile.name) {
            cafeName.textContent = profile.name;
        }

        if (cafePhone && profile.phone) {
            cafePhone.textContent = profile.phone;
        }

        if (cafeAddress && profile.address) {
            cafeAddress.textContent = profile.address;
        }

    } catch (error) {

        console.error("Cafe profile loading error:", error);
    }
}

// ======================================
// LOAD MENU FROM BACKEND
// ======================================

function getMenuData() {
    return [...defaultMenu];
}

function normalizeMenuItem(item, index) {

    return {

        id: String(item.id ?? item.itemId ?? index + 1),

        name: String(
            item.name ?? item.itemName ?? "Unnamed item"
        ).trim(),

        category: String(item.category ?? "Other").trim(),

        description: String(item.description ?? "").trim(),

        price: Number(item.price) || 0,

        image: TTImages.stored(item.image ?? item.imageUrl),

        available: item.available === true
    };
}

// ======================================
// AUTOMATIC MENU & STOCK REFRESH
// ======================================

const MENU_REFRESH_MS = 15000;

let menuRefreshTimer = null;
let menuRefreshRequest = null;
let menuSnapshotLoaded = false;

async function fetchMenuSnapshot(background) {

    const controller =
        typeof AbortController === "function"
            ? new AbortController()
            : null;

    const timeout = controller
        ? setTimeout(() => controller.abort(), 25000)
        : null;

    let nextMenu;

    try {

        const response = await fetch(

            API_URL +
            "?action=getMenu&cafeId=" +
            encodeURIComponent(CAFE_ID) +
            "&includeUnavailable=1",

            {
                cache: "no-store",
                ...(controller
                    ? { signal: controller.signal }
                    : {})
            }
        );

        if (!response.ok) {
            throw new Error(
                "Menu request failed. HTTP " + response.status
            );
        }

        const data = await response.json();

        if (!Array.isArray(data)) {
            throw new Error(
                "Invalid menu data for cafe: " + CAFE_ID
            );
        }

        nextMenu = data.map(normalizeMenuItem);

    } catch (error) {

        console.warn("Backend menu refresh error:", error);

        // Preserve the existing menu during a temporary
        // background network failure.

        if (!background || !menuSnapshotLoaded) {

            menuItems = [];

            menuSnapshotLoaded = false;

            renderCustomerCategories();
            renderMenu();
            updateCart();
            restorePending();
        }

        return false;

    } finally {

        if (timeout !== null) {
            clearTimeout(timeout);
        }
    }

    const changed =
        !menuSnapshotLoaded ||
        JSON.stringify(menuItems) !== JSON.stringify(nextMenu);

    menuSnapshotLoaded = true;

    // Only update the interface when menu data has changed.

    if (changed) {

        menuItems = nextMenu;

        renderCustomerCategories();

        renderMenu();

        updateCart();

        restorePending();
    }

    return true;
}

async function loadMenuFromBackend({ background = false } = {}) {

    // Avoid overlapping automatic refresh requests.

    while (menuRefreshRequest) {

        if (background) {
            return menuRefreshRequest;
        }

        await menuRefreshRequest;
    }

    const request = fetchMenuSnapshot(background);

    menuRefreshRequest = request;

    try {

        return await request;

    } finally {

        if (menuRefreshRequest === request) {
            menuRefreshRequest = null;
        }
    }
}

function refreshVisibleMenu() {

    if (
        document.hidden ||
        document.visibilityState === "hidden" ||
        isPlacingOrder
    ) {
        return;
    }

    void loadMenuFromBackend({
        background: true
    });
}

function startMenuAutoRefresh() {

    if (menuRefreshTimer !== null) return;

    // Automatically update stock every 15 seconds.

    menuRefreshTimer = setInterval(

        refreshVisibleMenu,

        MENU_REFRESH_MS
    );

    // Update when customer returns to the browser tab.

    document.addEventListener(
        "visibilitychange",
        refreshVisibleMenu
    );

    window.addEventListener(
        "focus",
        refreshVisibleMenu
    );

    window.addEventListener("pageshow", event => {

        if (event.persisted) {
            refreshVisibleMenu();
        }
    });
}

// ======================================
// ONLINE ORDERING AVAILABILITY
// ======================================

function setOrderingAvailability(available, message) {

    orderingAvailable = available === true;

    orderingAvailabilityMessage =
        message ||
        "Online ordering is temporarily unavailable. Please contact the cafe.";

    const notice = document.getElementById("ordering-notice");
    const text = document.getElementById("ordering-notice-text");

    if (notice) notice.hidden = orderingAvailable;

    if (text) text.textContent = orderingAvailabilityMessage;

    renderPaymentOptions();

    restorePending();

    renderMenu();
}

// ======================================
// LOAD CAFE DETAILS
// ======================================

async function loadCafeDetails() {

    if (checkingOrderingAvailability) return;

    checkingOrderingAvailability = true;

    const checkButton = document.getElementById(
        "ordering-check-button"
    );

    if (checkButton) checkButton.disabled = true;

    setOrderingAvailability(
        false,
        "Checking online ordering…"
    );

    try {

        const urlParams = new URLSearchParams(
            window.location.search
        );

        const cafeId = urlParams.get("cafe") || "C001";

        const response = await fetch(

            API_URL +
            "?action=getCafeDetails&cafeId=" +
            encodeURIComponent(cafeId)
        );

        if (!response.ok) {
            throw new Error("Cafe details request failed.");
        }

        const result = await response.json();

        if (!result.ok || !result.cafe) {

            throw new Error(
                result.error || "Cafe details not found."
            );
        }

        const cafe = result.cafe;

        if (String(cafe.cafeId) !== String(CAFE_ID)) {
            throw new Error("Cafe mismatch.");
        }

        paymentSettings = cafe;

        setOrderingAvailability(

            cafe.orderingAvailable === true,

            cafe.orderingAvailable === false
                ? "Online ordering is temporarily unavailable. Please contact the cafe."

                : cafe.orderingAvailable !== true
                    ? "Online ordering status could not be verified. Please try again."

                    : "Online ordering available."
        );

        const name = document.getElementById("customer-cafe-name");

        const phone = document.getElementById("customer-cafe-phone");

        const address = document.getElementById("customer-cafe-address");

        const logo = document.getElementById("customer-cafe-logo");

        if (name) {
            name.textContent = cafe.cafeName || "My Cafe";
        }

        if (phone) {
            phone.textContent = cafe.phone || "Contact Number";
        }

        if (address) {
            address.textContent = cafe.address || "Cafe Address";
        }

        if (logo) {

            customerImageLoader.setPhoto(
                logo,
                TTImages.stored(cafe.logoUrl)
            );
        }

    } catch (error) {

        console.error("Cafe details error:", error);

        paymentSettings = null;

        setOrderingAvailability(
            false,
            "Unable to confirm online ordering. Check again or contact the cafe."
        );

    } finally {

        checkingOrderingAvailability = false;

        if (checkButton) {
            checkButton.disabled = false;
        }
    }
}

// ======================================
// DISPLAY MENU
// ======================================

function renderMenu() {

    const menuGrid = document.getElementById("menu-grid");

    const searchInput = document.getElementById("search-input");

    if (!menuGrid) return;

    const searchValue = normalizeText(
        searchInput ? searchInput.value : ""
    );

    const filteredItems = menuItems.filter(item => {

        const matchesCategory =
            selectedCategory === "All" ||
            normalizeText(item.category) ===
                normalizeText(selectedCategory);

        const matchesSearch =
            normalizeText(item.name).includes(searchValue) ||
            normalizeText(item.category).includes(searchValue) ||
            normalizeText(item.description).includes(searchValue);

        return matchesCategory && matchesSearch;
    });

    if (filteredItems.length === 0) {

        menuGrid.innerHTML =
            '<p class="no-food-items">No food items found in this category.</p>';

        return;
    }

    menuGrid.innerHTML = filteredItems.map(item => {

        const safeId = escapeHTML(String(item.id));

        const imageMarkup = TTImages.isRef(item.image)

            ? `
                <img
                    data-tt-image-ref="${escapeHTML(item.image)}"
                    alt="${escapeHTML(item.name)}"
                    class="food-image"
                    style="display:none"
                >
                <div class="food-image-placeholder">
                    🍽️ Loading photo…
                </div>
            `

            : safeHttpImage(item.image)

                ? `
                    <img
                        src="${escapeHTML(safeHttpImage(item.image))}"
                        referrerpolicy="no-referrer"
                        alt="${escapeHTML(item.name)}"
                        class="food-image"
                        loading="lazy"
                        onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"
                    >

                    <div class="food-image-placeholder"
                        style="display:none;">
                        🍽️ Image unavailable
                    </div>
                `

                : `
                    <div class="food-image-placeholder">
                        🍽️ Image coming soon
                    </div>
                `;

        return `

            <div class="food-card${item.available ? "" : " food-card-sold-out"}">

                ${imageMarkup}

                <div class="food-details">

                    <h3>${escapeHTML(item.name)}</h3>

                    ${
                        item.available
                            ? ""
                            : '<span class="food-stock-badge">Out of Stock</span>'
                    }

                    <p class="food-description">
                        ${escapeHTML(item.description)}
                    </p>

                    <div class="food-bottom">

                        <span class="food-price">
                            ₹${item.price}
                        </span>

                        <button
                            class="add-button"
                            data-add-item="${safeId}"
                            ${orderingAvailable && item.available ? "" : "disabled"}
                        >
                            ${
                                !item.available
                                    ? "Sold Out"
                                    : orderingAvailable
                                        ? "+ Add"
                                        : "Unavailable"
                            }
                        </button>

                    </div>

                </div>

            </div>
        `;

    }).join("");

    menuGrid.querySelectorAll("[data-tt-image-ref]")
        .forEach(img => {

            const placeholder = img.nextElementSibling;

            customerImageLoader.setPhoto(

                img,

                img.dataset.ttImageRef,

                {
                    lazy: true,

                    onReady: () => {

                        if (placeholder) {
                            placeholder.style.display = "none";
                        }
                    },

                    onError: () => {

                        if (placeholder) {
                            placeholder.textContent =
                                "🍽️ Image unavailable";
                        }
                    }
                }
            );
        });

    menuGrid.querySelectorAll("[data-add-item]")
        .forEach(button => {

            button.addEventListener("click", () => {

                addToCart(button.dataset.addItem);
            });
        });
}

// ======================================
// CATEGORY FILTER
// ======================================

function filterCategory(category, button) {

    selectedCategory =
        String(category ?? "All").trim() || "All";

    document.querySelectorAll(".category")
        .forEach(btn => {

            btn.classList.remove("active");
        });

    if (button) {

        button.classList.add("active");
    }

    renderMenu();
}

// ======================================
// SEARCH MENU
// ======================================

function searchMenu() {

    renderMenu();
}

// ======================================
// CHECK ITEM AVAILABILITY
// ======================================

function isMenuItemAvailable(id) {

    return menuItems.some(item =>

        String(item.id) === String(id) &&
        item.available === true
    );
}

function hasUnavailableCartItems() {

    return cart.some(item =>

        !isMenuItemAvailable(item.id)
    );
}

// ======================================
// ADD TO CART
// ======================================

function addToCart(id) {

    if (!orderingAvailable) {
        return alert(orderingAvailabilityMessage);
    }

    if (isPlacingOrder || localStorage.getItem(PENDING_KEY)) {

        return alert("Resolve your pending order first.");
    }

    const item = menuItems.find(

        product => String(product.id) === String(id)
    );

    if (!item) {

        console.error("Menu item not found for cart:", id);

        return;
    }

    if (item.available !== true) {

        return alert("This item is currently out of stock.");
    }

    const existingItem = cart.find(

        product => String(product.id) === String(id)
    );

    if (existingItem) {

        existingItem.quantity++;

    } else {

        cart.push({

            ...item,

            quantity: 1
        });
    }

    updateCart();
}

// ======================================
// UPDATE CART
// ======================================

function updateCart() {

    const cartItems = document.getElementById("cart-items");

    const cartCount = document.getElementById("cart-count");

    const cartTotal = document.getElementById("cart-total");

    const totalQuantity = cart.reduce(

        (sum, item) => sum + item.quantity,

        0
    );

    const totalPrice = cart.reduce(

        (sum, item) => sum + item.price * item.quantity,

        0
    );

    if (cartCount) {

        cartCount.textContent = totalQuantity;
    }

    if (cartTotal) {

        cartTotal.textContent = `₹${totalPrice}`;
    }

    // Mobile cart bar.

    const mobileCartBar = document.getElementById("mobile-cart-bar");

    const mobileCartCount = document.getElementById("mobile-cart-count");

    const mobileCartTotal = document.getElementById("mobile-cart-total");

    if (mobileCartBar) {

        mobileCartBar.hidden = totalQuantity === 0;
    }

    if (mobileCartCount) {

        mobileCartCount.textContent =
            totalQuantity +
            (totalQuantity === 1 ? " Item" : " Items");
    }

    if (mobileCartTotal) {

        mobileCartTotal.textContent =
            "₹" + totalPrice.toFixed(2);
    }

    if (!cartItems) return;

    if (cart.length === 0) {

        restorePending();

        cartItems.innerHTML = `

            <p class="empty-cart">
                Your cart is empty.
            </p>
        `;

        return;
    }

    cartItems.innerHTML = cart.map(item => `

        <div class="cart-item">

            <div>

                <h4>${escapeHTML(item.name)}</h4>

                <p>₹${item.price} × ${item.quantity}</p>

                ${
                    isMenuItemAvailable(item.id)

                        ? ""

                        : '<p class="cart-stock-warning">Unavailable — remove this item.</p>'
                }

            </div>

            <div class="quantity-controls">

                <button
                    type="button"
                    data-quantity-item="${escapeHTML(String(item.id))}"
                    data-quantity-change="-1"
                >
                    −
                </button>

                <span>${item.quantity}</span>

                <button
                    type="button"
                    data-quantity-item="${escapeHTML(String(item.id))}"
                    data-quantity-change="1"
                    ${
                        orderingAvailable &&
                        isMenuItemAvailable(item.id)
                            ? ""
                            : "disabled"
                    }
                >
                    +
                </button>

            </div>

        </div>

    `).join("");

    cartItems.querySelectorAll("[data-quantity-item]")
        .forEach(button => {

            button.addEventListener("click", () => {

                changeQuantity(

                    button.dataset.quantityItem,

                    Number(button.dataset.quantityChange)
                );
            });
        });

    restorePending();
}

// ======================================
// CHANGE CART QUANTITY
// ======================================

function changeQuantity(id, change) {

    if (
        Number(change) > 0 &&
        (!orderingAvailable || !isMenuItemAvailable(id))
    ) {
        return;
    }

    if (isPlacingOrder || localStorage.getItem(PENDING_KEY)) {
        return;
    }

    const item = cart.find(

        product => String(product.id) === String(id)
    );

    if (!item) return;

    item.quantity += Number(change);

    if (item.quantity <= 0) {

        cart = cart.filter(

            product => String(product.id) !== String(id)
        );
    }

    updateCart();
}

// ======================================
// OPEN CART
// ======================================

function toggleCart() {

    const panel = document.getElementById("cart-panel");

    const overlay = document.getElementById("cart-overlay");

    if (panel) {

        panel.classList.add("show");
    }

    if (overlay) {

        overlay.classList.add("show");
    }

    // Check latest availability on opening the cart.

    refreshVisibleMenu();
}

// ======================================
// CLOSE CART
// ======================================

function closeCart() {

    const panel = document.getElementById("cart-panel");

    const overlay = document.getElementById("cart-overlay");

    if (panel) {

        panel.classList.remove("show");
    }

    if (overlay) {

        overlay.classList.remove("show");
    }
}

// ======================================
// PAYMENT OPTIONS
// ======================================


function renderPaymentOptions() {

    const select = document.getElementById("payment-method");

    const cards = document.getElementById("payment-method-cards");

    if (!select) return;

    const previous = select.value;

    const methods = [];

    if (paymentSettings?.cashfreePayment === "Yes" &&
        ["sandbox","production"].includes(paymentSettings.foodMode)) {
        const test = paymentSettings.foodMode === "sandbox";
        methods.push({
            value:"Cashfree", icon:"📱",
            title:test ? "Test checkout (no real payment)" : "Cashfree Checkout",
            description:test ? "Cashfree Sandbox • Test orders only" : "Choose UPI in Cashfree checkout"
        });
    }
    if (paymentSettings?.onlinePayment === "Yes") {
        methods.push({
            value: "UPI QR",
            icon: "📷",
            title: "Pay Online",
            description: "UPI QR, Google Pay, PhonePe or Paytm"
        });

    }

    // COUNTER PAYMENT OPTION

    if (paymentSettings?.cashPayment === "Yes") {

        methods.push({
            value: "Cash",
            icon: "💵",
            title: "Pay at Counter",
            description: "Pay directly at the cafe"
        });

    }

    // UPDATE PAYMENT DROPDOWN

    select.replaceChildren(
        new Option("Select Payment Method", "")
    );

    methods.forEach(method => {

        select.add(
            new Option(method.title, method.value)
        );

    });

    // RESTORE PREVIOUS PAYMENT SELECTION

    if (methods.some(method => method.value === previous)) {

        select.value = previous;

    }

    if (methods.length === 1) {

        select.value = methods[0].value;

    }

    select.disabled =
        !orderingAvailable ||
        isPlacingOrder ||
        methods.length === 0;

    // FALLBACK TO DROPDOWN

    if (!cards) {

        select.hidden = false;

        return;

    }

    cards.replaceChildren();

    // NO PAYMENT METHODS AVAILABLE

    if (methods.length === 0) {

        const message = document.createElement("p");

        message.className = "payment-subtitle";

        message.textContent =
            "Payment options are currently unavailable.";

        cards.appendChild(message);

        select.hidden = true;

        return;

    }

    // GENERATE PAYMENT CARDS

    methods.forEach(method => {

        const card = document.createElement("button");

        card.type = "button";

        card.className = "payment-method-card";

        card.dataset.value = method.value;

        card.disabled = select.disabled;

        const selected = select.value === method.value;

        card.classList.toggle("active", selected);

        card.setAttribute(
            "aria-pressed",
            String(selected)
        );

        const icon = document.createElement("span");

        icon.className = "payment-method-icon";

        icon.textContent = method.icon;

        icon.setAttribute("aria-hidden", "true");

        const content = document.createElement("span");

        content.className = "payment-method-copy";

        const title = document.createElement("strong");

        title.textContent = method.title;

        const description = document.createElement("small");

        description.textContent = method.description;

        content.append(title, description);

        const radio = document.createElement("span");

        radio.className = "payment-method-radio";

        radio.setAttribute("aria-hidden", "true");

        card.append(icon, content, radio);

        // SELECT PAYMENT METHOD

        card.addEventListener("click", () => {

            if (!orderingAvailable || isPlacingOrder) {

                return;

            }

            select.value = method.value;

            cards.querySelectorAll(
                ".payment-method-card"
            ).forEach(item => {

                const active =
                    item.dataset.value === method.value;

                item.classList.toggle("active", active);

                item.setAttribute(
                    "aria-pressed",
                    String(active)
                );

            });

            select.dispatchEvent(
                new Event("change", {
                    bubbles: true
                })
            );

        });

        cards.appendChild(card);

    });

    // HIDE OLD DROPDOWN

    select.hidden = true;

}


// ======================================
// CHECKOUT STATE
// ======================================

function restorePending() {

    const pending = Boolean(
        localStorage.getItem(PENDING_KEY)
    );

    const button = document.getElementById("checkout-button");

    const note = document.getElementById("checkout-note");

    if (isPlacingOrder) {

        button.disabled = true;

        button.textContent = "Placing order…";

        return;
    }

    if (pending) {

        // Retain retry protection for an unresolved order.

        button.disabled = false;

        button.textContent = "Retry pending order";

        note.textContent =
            "An earlier order request is unresolved. Retry the same request; do not pay again.";

    } else {

        const blockedByStock = hasUnavailableCartItems();

        button.disabled =
            !orderingAvailable || blockedByStock;

        button.textContent =

            !orderingAvailable
                ? "Ordering unavailable"

                : blockedByStock
                    ? "Review cart"

                    : "Confirm Order →";

        note.textContent =

            !orderingAvailable
                ? orderingAvailabilityMessage

                : blockedByStock
                    ? "Remove unavailable items before placing an order."

                    : "";
    }
}

// ======================================
// PLACE ORDER
// ======================================

async function placeOrder() {

    if (isPlacingOrder) return;

    const button = document.getElementById("checkout-button");

    let pending;

    try {

        pending = JSON.parse(
            localStorage.getItem(PENDING_KEY) || "null"
        );

        if (!pending) {

            if (!orderingAvailable) {

                throw new Error(orderingAvailabilityMessage);
            }

            if (hasUnavailableCartItems()) {

                throw new Error(
                    "Remove unavailable items from your cart first."
                );
            }

            const customerName = document
                .getElementById("customer-name")
                .value.trim();

            const tableNumber = document
                .getElementById("table-number")
                .value.trim();

            const selectedPaymentMethod = document
    .getElementById("payment-method")
    .value;

const paymentMethod =
    selectedPaymentMethod === "UPI QR"
        ? "Online UPI"
        : selectedPaymentMethod;
            if (
                !cart.length ||
                !customerName ||
                !tableNumber ||
                !paymentMethod
            ) {

                throw new Error(
                    "Add items and enter customer, table and payment details."
                );
            }

            if (
    (
        paymentMethod === "Cash" &&
        paymentSettings?.cashPayment !== "Yes"
    ) ||
    (
        paymentMethod === "Online UPI" &&
        paymentSettings?.onlinePayment !== "Yes"
    ) ||
    (
        paymentMethod === "Cashfree" &&
        paymentSettings?.cashfreePayment !== "Yes"
    )
) {

    throw new Error("Payment method unavailable.");
}

            const items = cart.map(item => ({ ...item }));

            pending = {

                action: "placeOrder",

                cafeId: CAFE_ID,

                requestId: "req_" + crypto.randomUUID(),

                customerName,

                tableNumber,

               paymentMethod,

                selectedPaymentMethod,
                foodMode: paymentMethod === "Cashfree" ? paymentSettings.foodMode : null,

                    items,

                instructions: document
                    .getElementById("special-instructions")
                    .value.trim()
            };

            localStorage.setItem(
                PENDING_KEY,
                JSON.stringify(pending)
            );
        }

        isPlacingOrder = true;

renderPaymentOptions();

button.disabled = true;

button.textContent = "Placing order…";

        const response = await fetch(API_URL, {

            method: "POST",

            headers: {

                "Content-Type": "text/plain;charset=utf-8"
            },

            body: JSON.stringify(pending)
        });

        if (!response.ok) {

            throw new Error(
                "Order response unavailable. Retry the same request."
            );
        }

        const result = await response.json();

        if (!result.ok || !result.orderId) {

            // Clear pending only for authoritative
            // backend rejections.

            if (
                !result.ok &&
                result.code === "ORDERING_UNAVAILABLE"
            ) {

                localStorage.removeItem(PENDING_KEY);

                setOrderingAvailability(

                    false,

                    result.error ||
                    "Online ordering is temporarily unavailable. Please contact the cafe."
                );

            } else if (
                !result.ok &&
                result.code === "MENU_ITEM_UNAVAILABLE"
            ) {

                localStorage.removeItem(PENDING_KEY);

                if (!cart.length && Array.isArray(pending.items)) {

                    cart = pending.items.map(item => ({
                        ...item
                    }));
                }

                await loadMenuFromBackend();
            }

            throw new Error(
                result.error || "Order response unavailable."
            );
        }

        const order = {

            ...pending,

            id: String(result.orderId),

            orderNumber: String(result.orderId),

            total: Number(result.total),

            status: result.status || "New",

            foodMode: result.foodMode,
            paymentMethod: result.paymentMethod,

            paymentStatus: result.paymentStatus,

            upiId: result.upiId,

            upiName: result.upiName,
            // Optional order-specific link issued by the merchant provider via the backend.
            upiIntentUri: result.upiIntentUri ?? null
        };

        if (
            !Number.isFinite(order.total) ||
            !order.paymentStatus
        ) {

            throw new Error("Updated backend response required.");
        }

        const orders = readLocalArray(ORDERS_KEY)
            .filter(o => o.id !== order.id);

        orders.push(order);

        localStorage.setItem(
            ORDERS_KEY,
            JSON.stringify(orders)
        );

        localStorage.setItem(
            CURRENT_ORDER_KEY,
            order.id
        );

        localStorage.removeItem(PENDING_KEY);

        cart = [];

        updateCart();

        closeCart();

        document.getElementById("checkout-note").textContent = "";

        renderOrderTracking(order.id);

        startOrderStatusTracking(order.id);

        document.getElementById("order-tracking-section")
            .scrollIntoView({

                behavior: "smooth"
            });

    } catch (error) {

        alert(error.message);

    } finally {

        isPlacingOrder = false;

        renderPaymentOptions();

        updateCart();

        restorePending();
    }
}

// ======================================
// ORDER PAYMENT
// ======================================
const cashfreeBusyOrders = new Set();

const cashfreeLastCheck = new Map();

// CASHFREE API REQUEST

async function requestCashfree(action, orderId, phone) {
    const local = readLocalArray(ORDERS_KEY).find(o=>String(o.id)===String(orderId));
    if (!local?.requestId) throw Error("Open the original order on this device.");

    const response = await fetch(
        "/api/payments/" + action,
        {
            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify({
                cafeId: CAFE_ID,
                orderId, requestId:local.requestId, phone
            })
        }
    );

    const result = await response.json();

    if (!response.ok || !result.ok) {

        throw new Error(
            result.error || "Payment request failed."
        );
    }

    return result;
}

// OPEN CASHFREE CHECKOUT

async function handleCashfreePayment(
    order,
    openCheckout = true, phone
) {

    const orderId = String(order.id);

    if (cashfreeBusyOrders.has(orderId)) return;

    cashfreeBusyOrders.add(orderId);

    renderOrderTracking(orderId);

    let errorMessage = "";

    try {

        if (openCheckout) {

            const response = await requestCashfree(
                "checkout",
                orderId, phone
            );

            if (response.closed) throw Error("Checkout expired. Contact the cafe before retrying.");
            if (response.verificationPending) errorMessage = "Payment pending. Check status before retrying.";
            if (response.mode !== (order.foodMode || "sandbox")) throw Error("Payment mode changed. Refresh your order.");
            if (
                !response.paid &&
                !response.verificationPending
            ) {

                if (!response.paymentSessionId) {

                    throw new Error(
                        "Payment session unavailable."
                    );
                }

                if (typeof Cashfree !== "function") {

                    throw new Error(
                        "Cashfree SDK could not load."
                    );
                }

                const cashfree = Cashfree({
                    mode: response.mode
                });

                const checkoutResult =
                    await cashfree.checkout({

                        paymentSessionId:
                            response.paymentSessionId,

                        redirectTarget: "_modal"
                    });

                if (checkoutResult?.error) {

                    errorMessage =
                        checkoutResult.error.message ||
                        "Checkout was not completed.";
                }
            }
        }

    } catch (error) {

        errorMessage = error.message;
    }

    try {

        cashfreeLastCheck.set(
            orderId,
            Date.now()
        );

        const verification = await requestCashfree(
            "verify",
            orderId
        );

        if (verification.paid) {

            errorMessage = "";
        }

    } catch (error) {

        errorMessage =
            errorMessage || error.message;

    } finally {

        cashfreeBusyOrders.delete(orderId);

        await checkOrderStatus(orderId);

        renderOrderTracking(orderId);
    }

    if (errorMessage) {

        alert(errorMessage);
    }
}

// RENDER CASHFREE PAYMENT BUTTON

function renderCashfreePayment(order, box) {

    const notice = document.createElement("p");
    const mode = order.foodMode || "sandbox";

    notice.textContent =
        mode === "sandbox" ? "Test order only. No real payment." :
        "Select UPI in Cashfree checkout. If debited, check status instead of paying again.";

    box.append(notice);

    if (order.paymentStatus === "Paid") {

        const success = document.createElement("p");

        success.textContent =
            mode === "sandbox" ? "Test payment verified." : "Payment verified.";

        success.style.color = "green";

        box.append(success);

        return;
    }

    if (
        order.paymentStatus !== "Pending" ||
        order.status === "Cancelled"
    ) {
        return;
    }

    const button = document.createElement("button");

    button.className = "checkout-button";

    button.disabled = cashfreeBusyOrders.has(
        String(order.id)
    );

    button.textContent = button.disabled
        ? "Processing payment..."
        : "Pay ₹" + Number(order.total).toFixed(2);

    const phone = document.createElement("input");
    phone.type="tel";
    phone.autocomplete="tel-national";
    phone.inputMode="numeric";
    phone.maxLength=10;
    phone.placeholder="10-digit mobile number";
    phone.setAttribute("aria-label","Mobile number for Cashfree checkout");
    phone.style.cssText="width:100%;box-sizing:border-box;padding:12px;margin:12px 0;border:1px solid #ccc;border-radius:10px";
    if (mode === "sandbox") phone.value="9898989898";
    if (!["sandbox","production"].includes(mode)) {
        box.append("Older order. Confirm payment with the cafe.");
        return;
    }
    box.append(phone);
    button.type="button";
    button.onclick = () => {
        if (!/^[6-9]\d{9}$/.test(phone.value.trim())) {
            phone.focus();
            alert("Enter a 10-digit Indian mobile number for checkout.");
            return;
        }
        handleCashfreePayment(order, true,phone.value.trim());
    };

    box.append(button);

    const verifyButton = document.createElement("button");

    verifyButton.type="button";
    verifyButton.className = "checkout-button";

    verifyButton.style.marginTop = "10px";

    verifyButton.textContent = "Check Payment Status";

    verifyButton.disabled = button.disabled;

    verifyButton.onclick = () => {

        handleCashfreePayment(order, false);
    };

    box.append(verifyButton);
}

// Keep the scan QR separate. Never copy a static QR's mode or invent merchant codes.
// Optional create-order response: upiIntentUri = "upi://pay?...".
// The backend must authenticate the provider, bind tr to this order and verify settlement.
// These client checks only catch malformed or mismatched links.
function getAppPaymentUri(order, qrUri) {
    const raw = order.upiIntentUri;
    if (raw == null) return qrUri; // Existing direct links for legacy orders.
    if (typeof raw !== "string" || raw.length > 4096 ||
        !/^upi:\/\/pay\?[^#\s\x00-\x1f\x7f]+$/.test(raw) ||
        /%(?![0-9a-f]{2})/i.test(raw)) return null;

    const params = new URLSearchParams(raw.slice(10));
    const seen = new Set();
    for (const [key, value] of params) {
        const name = key.toLowerCase();
        if (!/^[a-z][a-z0-9_]*$/i.test(key) || seen.has(name) ||
            /[\x00-\x1f\x7f]/.test(value)) return null;
        seen.add(name);
    }
    const amount = params.get("am");
    if (params.get("pa")?.toLowerCase() !== order.upiId.trim().toLowerCase() ||
        !params.get("pn")?.trim() || !params.get("tr")?.trim() ||
        params.get("cu") !== "INR" ||
        !/^\d+(?:\.\d{1,2})?$/.test(amount) ||
        Number(amount) !== order.total) return null;
    return raw; // Preserve original encoding and any provider signature.
}

function renderOrderPayment(order) {

    const box = document.getElementById("tracking-payment");

    if (!box) return;

    box.replaceChildren();

    const heading = document.createElement("h3");
    heading.textContent = "Payment";
    box.append(heading);

    const info = document.createElement("p");

    info.textContent =
        `${order.paymentMethod || "Not Recorded"} · ${order.paymentStatus || "Not Recorded"}`;

    box.append(info);
    if (order.paymentMethod === "Cashfree") {

    renderCashfreePayment(order, box);

    return;
}
    if (order.status === "Cancelled") {

        box.append(
            "Order cancelled. Contact the cafe about any payment already made."
        );

        return;
    }

    if (
        order.paymentMethod !== "Online UPI" ||
        order.paymentStatus !== "Verification Pending"
    ) {
        return;
    }

    if (
        typeof order.upiId !== "string" || !order.upiId.trim() ||
        typeof order.upiName !== "string" || !order.upiName.trim() ||
        !Number.isFinite(order.total) ||
        !(order.total > 0)
    ) {
        box.append("Contact cafe for payment details.");
        return;
    }

    const amount = document.createElement("h2");

    amount.textContent = `₹${order.total.toFixed(2)}`;

    amount.style.textAlign = "center";

    box.append(amount);

    const uri = "upi://pay?" +

        new URLSearchParams({

            pa: order.upiId,
            pn: order.upiName,
            am: order.total.toFixed(2),
            cu: "INR",
            ...(/^ORD_[a-f0-9]{32}$/i.test(order.id)
                ? { tr: order.id.slice(4) } : {}),
            tn: "TableTap Order"

        }).toString().replace(/\+/g, "%20");

    const payee = document.createElement("p");

    payee.textContent =
        `${order.upiName} · ${order.upiId}`;

    payee.style.textAlign = "center";

    box.append(payee);

    const note = document.createElement("p");

    note.textContent =
        "Verify the recipient and amount before paying. Pay only once.";

    box.append(note);

    // CREATE PAYMENT BUTTON

    function createButton(text, action) {

        const button = document.createElement("button");

        button.type = "button";

        button.className = "checkout-button";

        button.textContent = text;

        button.style.marginTop = "10px";

        button.style.width = "100%";

        button.addEventListener("click", action);

        return button;
    }

    // QR PAYMENT SECTION

    const qrSection = document.createElement("div");

    const qr = document.createElement("div");

    qr.className = "payment-qr";

    qrSection.append(qr);

    try {
        new QRCode(qr, {
            text: uri,
            width: 200,
            height: 200,
            correctLevel: QRCode.CorrectLevel.M
        });
    } catch {
        qr.textContent = "QR unavailable. Check with the cafe before paying.";
    }

    const appUri = getAppPaymentUri(order, uri);
    const android = /Android/i.test(navigator.userAgent);
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
        (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const hint = document.createElement("p");
    hint.style.cssText = "margin:14px 0 8px;text-align:center;font-size:14px;font-weight:700;";
    hint.textContent = android || ios ? "Or pay with an installed UPI app" :
        "Scan with Google Pay, PhonePe or Paytm on your phone";
    qrSection.append(hint);

    if ((android || ios) && !appUri) {
        hint.textContent = "App payment details do not match this order or are incomplete. Check with the cafe before paying.";
    } else if (android || ios) {
        const query = appUri.slice(appUri.indexOf("?") + 1);
        const apps = [
            ["Google Pay", "com.google.android.apps.nbu.paisa.user", "gpay://upi/pay?", "#1557aa"],
            ["PhonePe", "com.phonepe.app", "phonepe://pay?", "#5f259f"],
            ["Paytm", "net.one97.paytm", "paytmmp://pay?", "#003a70"]
        ];
        const choices = document.createElement("div");
        choices.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(82px,1fr));gap:7px;width:100%;";
        for (const [name, pkg, scheme, color] of apps) {
            const link = document.createElement("a");
            link.textContent = name;
            link.href = android
                ? "intent://pay?" + query + "#Intent;scheme=upi;package=" + pkg + ";end"
                : scheme + query;
            link.setAttribute("aria-label", "Pay ₹" + order.total.toFixed(2) + " with " + name);
            link.style.cssText = "display:flex;justify-content:center;align-items:center;min-height:48px;border-radius:12px;text-decoration:none;font-size:13px;font-weight:700;color:white;background:" + color;
            choices.append(link);
        }
        qrSection.append(choices);
        if (android) {
            const other = document.createElement("a");
            other.href = appUri;
            other.textContent = "Other UPI apps";
            other.style.cssText = "display:block;padding:12px;text-align:center;color:#165e4a;font-weight:700;";
            qrSection.append(other);
        }
        const fallback = document.createElement("p");
        fallback.style.cssText = "font-size:13px;line-height:1.5;text-align:center;margin:8px 0;";
        fallback.textContent = "Security decline? Check payment history and contact your UPI app support. If pending or debited, do not pay again.";
        qrSection.append(fallback);
    }
    box.append(qrSection);

    // COPY UPI ID

    box.append(

        createButton("📋 Copy UPI ID", async () => {

            try {

                await navigator.clipboard.writeText(
                    order.upiId
                );

                alert("UPI ID copied successfully!");

            } catch (error) {

                alert("Please copy manually: " + order.upiId);

            }

        })

    );

    // PAYMENT CONFIRMATION

    box.append(

        createButton("✓ I Have Paid", () => {

            alert(
                "Please wait for the cafe to verify your payment. Do not pay again."
            );

        })

    );

}
// ======================================
// ORDER TRACKING
// ======================================

function renderOrderTracking(orderId) {

    const orders = readLocalArray(ORDERS_KEY);

    const order = orders.find(

        item => String(item.id) === String(orderId)
    );

    if (!order) return;

    const trackingSection =
        document.getElementById("order-tracking-section");

    if (trackingSection) {

        trackingSection.style.display = "block";
    }

    const orderIdElement =
        document.getElementById("tracking-order-id");

    const customerElement =
        document.getElementById("tracking-customer-name");

    const tableElement =
        document.getElementById("tracking-table-number");

    const totalElement =
        document.getElementById("tracking-total");

    const itemsContainer =
        document.getElementById("tracking-items");

    const statusElement =
        document.getElementById("tracking-current-status");

    if (orderIdElement) {

        orderIdElement.textContent = order.orderNumber;
    }

    if (customerElement) {

        customerElement.textContent = order.customerName;
    }

    if (tableElement) {

        tableElement.textContent = order.tableNumber;
    }

    if (totalElement) {

        totalElement.textContent = "₹" + order.total;
    }

    if (itemsContainer) {

        itemsContainer.innerHTML = (order.items || [])
            .map(item => `

                <div class="tracking-item">

                    <span>
                        ${escapeHTML(item.name)} × ${Number(item.quantity) || 0}
                    </span>

                    <strong>
                        ₹${(Number(item.price) || 0) * (Number(item.quantity) || 0)}
                    </strong>

                </div>

            `).join("");
    }

    const statuses = [

        "New",

        "Accepted",

        "Preparing",

        "Ready",

        "Completed"
    ];

    renderOrderPayment(order);

    const currentStatus =

        order.status === "Cancelled"

            ? "Cancelled"

            : statuses.includes(order.status)

                ? order.status

                : "New";

    const currentIndex = statuses.indexOf(currentStatus);

    if (statusElement) {

        statusElement.textContent = currentStatus;
    }

    document.querySelectorAll(".status-step")
        .forEach((step, index) => {

            step.classList.remove(
                "active",
                "completed"
            );

            if (index < currentIndex) {

                step.classList.add("completed");

            } else if (index === currentIndex) {

                step.classList.add("active");
            }
        });
}

// ======================================
// CHECK LATEST ORDER STATUS
// ======================================

async function checkOrderStatus(orderId) {

    if (isCheckingOrderStatus) return;

    isCheckingOrderStatus = true;

    try {

        const cashfreeLocalOrder = readLocalArray(ORDERS_KEY)
    .find(item => String(item.id) === String(orderId));

if (
    cashfreeLocalOrder?.paymentMethod === "Cashfree" &&
    cashfreeLocalOrder?.paymentStatus === "Pending" &&
    !cashfreeBusyOrders.has(String(orderId)) &&
    Date.now() -
        (cashfreeLastCheck.get(String(orderId)) || 0) >
        20000
) {

    cashfreeLastCheck.set(
        String(orderId),
        Date.now()
    );

    await requestCashfree("verify", orderId)
        .catch(error => console.warn(error.message));
}

        const url =

            API_URL +

            "?action=getOrderStatus&orderId=" +

            encodeURIComponent(orderId) +

            "&cafeId=" +

            encodeURIComponent(CAFE_ID);

        const response = await fetch(url);

        if (!response.ok) {

            throw new Error("Status request failed");
        }

        const result = await response.json();

        if (!result.ok) {

            throw new Error(
                result.error || "Status unavailable"
            );
        }

        const statuses = [

            "New",

            "Accepted",

            "Preparing",

            "Ready",

            "Completed"
        ];

        if (![...statuses, "Cancelled"].includes(result.status)) {

            throw new Error("Invalid order status");
        }

        const currentOrderId = localStorage.getItem(
            CURRENT_ORDER_KEY
        );

        if (String(currentOrderId) !== String(orderId)) {

            return;
        }

        const orders = readLocalArray(ORDERS_KEY);

        const order = orders.find(

            item => String(item.id) === String(orderId)
        );

        if (!order) return;

        if (

            order.status !== result.status ||

            order.paymentStatus !== result.paymentStatus
        ) {

            order.paymentStatus = result.paymentStatus;

            order.paymentMethod = result.paymentMethod;

            order.status = result.status;

            localStorage.setItem(

                ORDERS_KEY,

                JSON.stringify(orders)
            );

            console.log(
                "Customer order status updated:",
                result.status
            );

            renderOrderTracking(orderId);
        }

        if (

            result.status === "Cancelled" ||

            (
                result.status === "Completed" &&

                result.paymentStatus !== "Verification Pending"
            )
        ) {

            stopOrderStatusTracking();
        }

    } catch (error) {

        console.error("Live tracking error:", error);

    } finally {

        isCheckingOrderStatus = false;
    }
}

// ======================================
// START LIVE ORDER TRACKING
// ======================================

function startOrderStatusTracking(orderId) {

    stopOrderStatusTracking();

    if (!orderId) return;

    checkOrderStatus(orderId);

    trackingInterval = setInterval(() => {

        checkOrderStatus(orderId);

    }, 5000);
}

// ======================================
// STOP LIVE ORDER TRACKING
// ======================================

function stopOrderStatusTracking() {

    if (trackingInterval) {

        clearInterval(trackingInterval);

        trackingInterval = null;
    }
}

// ======================================
// LIVE STATUS UPDATE IN OTHER TABS
// ======================================

window.addEventListener("storage", function(event) {

    if (event.key === ORDERS_KEY) {

        const currentOrderId = localStorage.getItem(
            CURRENT_ORDER_KEY
        );

        if (currentOrderId) {

            renderOrderTracking(currentOrderId);
        }
    }
});

// ======================================
// INITIALIZE APPLICATION
// ======================================

async function initializeApp() {

    updateCart();

    renderPaymentOptions();

    restorePending();

    document.getElementById("ordering-check-button")
        ?.addEventListener("click", async () => {

            await loadCafeDetails();

            await loadMenuFromBackend();
        });

    const searchInput = document.getElementById("search-input");

    if (searchInput) {

        searchInput.addEventListener("input", searchMenu);
    }

    await loadCafeDetails();

    await loadMenuFromBackend();

    // START AUTOMATIC STOCK REFRESH

    startMenuAutoRefresh();

    const currentOrderId = localStorage.getItem(
        CURRENT_ORDER_KEY
    );

    if (currentOrderId) {

        renderOrderTracking(currentOrderId);

        startOrderStatusTracking(currentOrderId);
    }

    console.log(
        "TableTap customer page initialized."
    );
}

document.addEventListener(
    "DOMContentLoaded",
    initializeApp
);

// ======================================
// DYNAMIC CUSTOMER CATEGORIES
// ======================================

function renderCustomerCategories() {

    const container = document.getElementById("categories");

    if (!container) return;

    const categories = [...new Set(

        menuItems

            .map(item => String(item.category || "").trim())

            .filter(name => name && name !== "All")
    )];

    container.innerHTML = "";

    const allCategories = [

        "All",

        ...categories
    ];

    if (!allCategories.includes(selectedCategory)) {

        selectedCategory = "All";
    }

    allCategories.forEach(category => {

        const button = document.createElement("button");

        button.type = "button";

        button.className = "category";

        button.textContent = category;

        if (category === selectedCategory) {

            button.classList.add("active");
        }

        button.addEventListener("click", function() {

            filterCategory(category, button);
        });

        container.appendChild(button);
    });
}