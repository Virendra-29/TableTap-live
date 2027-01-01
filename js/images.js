/* TableTap image selection, compression and private Drive-backed delivery. */
const TTImages = (() => {
    "use strict";
    const LIMIT = 100 * 1024;
    const REF = /^ttimg:[A-Za-z0-9_-]{10,100}$/;
    const DATA = /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;
    function isRef(value) { return typeof value === "string" && REF.test(value); }
    function isData(value) { return typeof value === "string" && value.length <= 140000 && DATA.test(value); }
    function external(value) {
        try {
            const url = new URL(String(value || ""));
            return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
        } catch (_) { return ""; }
    }
    function stored(value) { return isRef(value) ? value : external(value); }

    // Upload selections are decoded locally, downsized and re-encoded to
    // remove embedded metadata. Food photos use JPEG; logos prefer PNG
    // for transparency. SVG and unrecognized files are never uploaded raw.
    function readAsData(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error("Unable to read photo."));
            reader.readAsDataURL(blob);
        });
    }
    function toBlob(canvas, mime, quality) {
        return new Promise(resolve => canvas.toBlob(resolve, mime, quality));
    }
    async function compress(file, kind) {
        if (!file || file.size <= 0 || file.size > 15 * 1024 * 1024) throw new Error("Select a photo smaller than 15 MB.");
        if (file.type && !["image/jpeg", "image/png", "image/webp", "image/jpg"].includes(file.type))
            throw new Error("Choose a JPEG, PNG or WebP photo.");
        if (!file.type && !/\.(jpe?g|png|webp)$/i.test(file.name || ""))
            throw new Error("Choose a JPEG, PNG or WebP photo.");
        const local = URL.createObjectURL(file);
        try {
            const image = new Image();
            await new Promise((resolve, reject) => {
                image.onload = resolve; image.onerror = () => reject(new Error("Photo could not be opened."));
                image.src = local;
            });
            const w = image.naturalWidth, h = image.naturalHeight;
            if (!w || !h || w * h > 60000000) throw new Error("Photo resolution is too large. Select a smaller photo.");
            const canvas = document.createElement("canvas");
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Image processing is not supported in this browser.");
            const logo = kind === "logo";
            const maxSide = logo ? 480 : 850;
            let side = Math.min(maxSide, Math.max(w, h));
            for (let attempt = 0; attempt < 7; attempt++) {
                const scale = side / Math.max(w, h);
                canvas.width = Math.max(1, Math.round(w * scale));
                canvas.height = Math.max(1, Math.round(h * scale));
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                if (logo && attempt < 4) {
                    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                    const png = await toBlob(canvas, "image/png");
                    if (png && png.type === "image/png" && png.size <= LIMIT) return await readAsData(png);
                } else {
                    ctx.fillStyle = "#ffffff";
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                    for (const q of [0.88, 0.75, 0.62, 0.48]) {
                        const jpeg = await toBlob(canvas, "image/jpeg", q);
                        if (jpeg && jpeg.type === "image/jpeg" && jpeg.size <= LIMIT) return await readAsData(jpeg);
                    }
                }
                // Small/complex logos fall back to JPEG after trying PNG.
                side = Math.max(96, Math.floor(side * 0.76));
            }
            throw new Error("Photo could not be compressed below 100 KB.");
        } finally { URL.revokeObjectURL(local); }
    }

    // Batches up to six references, one pending backend request at a time.
    // Cache is TAB MEMORY only, bound to the cafe and authentication context.
    function createLoader(context, fetchBatch) {
        const cache = new Map(), queued = new Map(), pending = new Map();
        let active = false, timer = null;
        const scope = ctx => JSON.stringify([String(ctx.cafeId || ""), String(ctx.token || "")]);
        const key = (ctx, ref) => scope(ctx) + "|" + ref;
        function remember(k, value) {
            if (!value) return;
            cache.set(k, value);
            while (cache.size > 100) cache.delete(cache.keys().next().value);
        }
        function resolve(ref, suppliedContext) {
            if (!isRef(ref)) return Promise.resolve(external(ref));
            const ctx = suppliedContext || context(), k = key(ctx, ref);
            if (cache.has(k)) return Promise.resolve(cache.get(k));
            if (pending.has(k)) return pending.get(k);
            let callback;
            const promise = new Promise(r => { callback = r; });
            pending.set(k, promise); queued.set(k, { ctx, ref, callback });
            if (!active && timer === null) timer = setTimeout(flush, 25);
            return promise;
        }
        async function flush() {
            timer = null; if (active) return; active = true;
            try {
                while (queued.size) {
                    const first = queued.values().next().value, group = [];
                    for (const [k, job] of queued) {
                        if (scope(job.ctx) === scope(first.ctx)) {
                            group.push([k, job]); queued.delete(k);
                            if (group.length === 6) break;
                        }
                    }
                    let timeout = null, result = {};
                    try {
                        const response = await Promise.race([
                            fetchBatch(group.map(([, job]) => job.ref), first.ctx),
                            new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Image request timed out.")), 20000); })
                        ]);
                        result = response?.images || {};
                    } catch (_) { } finally { if (timeout !== null) clearTimeout(timeout); }
                    for (const [k, job] of group) {
                        const value = isData(result[job.ref]) ? result[job.ref] : "";
                        remember(k, value); pending.delete(k); job.callback(value);
                    }
                }
            } finally { active = false; }
        }
        // A request from a previous form/tab must never overwrite a newer selection.
        const versions = new WeakMap();
        function setPhoto(img, value, options = {}) {
            if (!img) return Promise.resolve(false);
            const version = (versions.get(img) || 0) + 1;
            versions.set(img, version);
            img.removeAttribute("src");
            img.style.display = "none";
            img.referrerPolicy = "no-referrer";
            const fail = () => {
                if (versions.get(img) !== version) return false;
                img.style.display = "none"; options.onError?.(); return false;
            };
            const apply = src => new Promise(done => {
                if (versions.get(img) !== version) { done(false); return; }
                if (!src) { done(fail()); return; }
                let settled = false;
                const finish = ok => {
                    if (settled) return;
                    settled = true; img.removeEventListener("load", loaded); img.removeEventListener("error", failed);
                    if (versions.get(img) !== version) { done(false); return; }
                    if (ok) { img.style.display = options.display || "block"; options.onReady?.(); done(true); }
                    else done(fail());
                };
                const loaded = () => finish(true), failed = () => finish(false);
                img.addEventListener("load", loaded); img.addEventListener("error", failed);
                img.src = src;
                if (img.complete && img.naturalWidth) finish(true);
            });
            const src = isData(value) && options.allowData ? value : external(value);
            if (src) return apply(src);
            if (!isRef(value)) { options.onError?.(); return Promise.resolve(false); }
            const ctx = context();
            const run = () => resolve(value, ctx).then(apply);
            // Observe the visible parent because image itself is hidden until loaded.
            if (options.lazy && typeof IntersectionObserver === "function" && img.parentElement) {
                return new Promise(done => {
                    let cleanup = null;
                    const observer = new IntersectionObserver(entries => {
                        if (entries.some(e => e.isIntersecting)) {
                            stop();
                            if (versions.get(img) !== version || !img.isConnected) { done(false); return; }
                            run().then(done);
                        }
                    }, { rootMargin: "250px" });
                    const stop = () => { observer.disconnect(); cleanup?.disconnect(); };
                    observer.observe(img.parentElement);
                    if (typeof MutationObserver === "function") {
                        cleanup = new MutationObserver(() => {
                            if (!img.isConnected || versions.get(img) !== version) { stop(); done(false); }
                        });
                        cleanup.observe(document.body, { childList: true, subtree: true });
                    }
                });
            }
            return run();
        }
        return { resolve, setPhoto };
    }

    function createPicker(config) {
        const file = document.getElementById(config.file),
            url = document.getElementById(config.url),
            preview = document.getElementById(config.preview),
            status = document.getElementById(config.status),
            remove = document.getElementById(config.remove);
        if (!file || !url || !preview || !status || !remove) return null;
        let original = "", selected = "", mode = "original", sequence = 0, processing = false;
        const message = (text, isError = false) => { status.textContent = text; status.classList.toggle("image-error", isError); };
        function display(value, uploaded = false) {
            config.loader.setPhoto(preview, value, { allowData: uploaded });
            if (value) remove.hidden = false; else remove.hidden = true;
        }
        function reset(value) {
            sequence++; processing = false; original = stored(value); selected = ""; mode = "original";
            file.value = ""; url.value = isRef(original) ? "" : original;
            display(original);
            message(isRef(original) ? "Saved uploaded photo. Choose a new photo to replace it." : original ? "Current image link." : "Choose a photo from your device.");
        }
        file.addEventListener("change", async () => {
            const chosen = file.files?.[0]; if (!chosen) return;
            const seq = ++sequence; processing = true; message("Preparing photo…");
            try {
                const data = await compress(chosen, config.kind);
                if (seq !== sequence) return;
                if (!isData(data)) throw new Error("Image format could not be prepared.");
                selected = data; mode = "file"; url.value = ""; display(selected, true);
                message("Photo ready. Save to upload it.");
            } catch (error) {
                if (seq !== sequence) return;
                file.value = ""; message((error.message || "Photo could not be prepared.") + " Previous photo selection kept.", true);
            } finally { if (seq === sequence) processing = false; }
        });
        url.addEventListener("input", () => {
            sequence++; processing = false; selected = ""; mode = "url"; file.value = "";
            const value = external(url.value.trim()); display(value);
            message(url.value.trim() && !value ? "Enter a valid HTTP or HTTPS image link." : "Save to use this image link.", Boolean(url.value.trim() && !value));
        });
        remove.addEventListener("click", () => {
            sequence++; processing = false; selected = ""; mode = "remove"; file.value = ""; url.value = "";
            display(""); message("Photo will be removed when you save.");
        });
        function payload() {
            if (processing) throw new Error("Please wait while the photo is being prepared.");
            if (mode === "file") return { value: "", imageData: selected };
            if (mode === "remove") return { value: "" };
            if (mode === "url") {
                if (url.value.trim() && !external(url.value.trim())) throw new Error("Enter a valid HTTP or HTTPS image link.");
                return { value: url.value.trim() };
            }
            return { value: original };
        }
        return { reset, payload };
    }
    return { isRef, isData, stored, external, compress, createLoader, createPicker };
})();
