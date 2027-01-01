const crypto = require("crypto");
const sharp = require("sharp");
const pool = require("./db");

const LIMIT = 100 * 1024;
const REF = /^ttimg:[A-Za-z0-9_-]{10,100}$/;

function fail(message, status = 400) {
    throw Object.assign(new Error(message), {
        httpStatus: status
    });
}

async function prepareImage(data, kind) {

    if (data == null || data === "") return null;

    if (typeof data !== "string" || data.length > 140000) {
        fail("Invalid image size.");
    }

    const match = data.match(
        /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/
    );

    if (!match) fail("Invalid image format.");

    const input = Buffer.from(match[2], "base64");

    if (!input.length || input.length > LIMIT) {
        fail("Image must be smaller than 100 KB.");
    }

    const jpeg = input.subarray(0, 3).equals(
        Buffer.from([255, 216, 255])
    );

    const png = input.subarray(0, 8).equals(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    );

    if (
        (match[1] === "jpeg" && !jpeg) ||
        (match[1] === "png" && !png)
    ) {
        fail("Invalid image content.");
    }

    try {

        const options = {
            limitInputPixels: 1000000,
            failOn: "error"
        };

        const metadata = await sharp(input, options).metadata();

        if (
            metadata.format !== match[1] ||
            !metadata.width ||
            !metadata.height ||
            metadata.width * metadata.height > 1000000 ||
            (metadata.pages || 1) > 1
        ) {
            fail("Invalid image dimensions.");
        }

        const maxSide = kind === "logo" ? 480 : 850;

        const pipeline = () => sharp(input, options)
            .rotate()
            .resize(maxSide, maxSide, {
                fit: "inside",
                withoutEnlargement: true
            });

        if (kind === "logo" && png) {

            const bytes = await pipeline()
                .png({ compressionLevel: 9 })
                .toBuffer();

            if (bytes.length <= LIMIT) {
                return { mime: "image/png", bytes };
            }
        }

        for (const quality of [85, 70, 55, 40, 30]) {

            const bytes = await pipeline()
                .flatten({ background: "#ffffff" })
                .jpeg({ quality })
                .toBuffer();

            if (bytes.length <= LIMIT) {
                return { mime: "image/jpeg", bytes };
            }
        }

        fail("Image could not be compressed.");

    } catch (error) {

        if (error.httpStatus) throw error;

        fail("Image could not be processed.");
    }
}

async function withCafeTransaction(user, work) {

    const db = await pool.connect();

    try {

        await db.query("BEGIN");

        const { rows } = await db.query(`
            SELECT *
            FROM cafes
            WHERE cafe_id = $1
              AND id = $2
              AND username = $3
              AND status = 'Active'
            FOR UPDATE
        `, [user.cafeId, user.id, user.username]);

        if (!rows.length) {
            fail("Session is invalid.", 401);
        }

        const result = await work(db, rows[0]);

        await db.query("COMMIT");

        return result;

    } catch (error) {

        await db.query("ROLLBACK").catch(() => {});
        throw error;

    } finally {

        db.release();
    }
}

async function saveSelection(
    db,
    cafeId,
    menuId,
    value,
    previous,
    upload,
    safeImage
) {

    if (!upload && REF.test(String(value || ""))) {

        if (value !== previous) {
            fail("Invalid image reference.");
        }

        return previous;
    }

    const url = upload ? "" : safeImage(value);

    await db.query(`
        DELETE FROM cafe_media
        WHERE cafe_id = $1
          AND menu_id IS NOT DISTINCT FROM $2::int
    `, [cafeId, menuId]);

    if (!upload) return url;

    const ref = "ttimg:" +
        crypto.randomBytes(16).toString("hex");

    await db.query(`
        INSERT INTO cafe_media (
            image_ref,
            cafe_id,
            menu_id,
            mime_type,
            image_bytes
        )
        VALUES ($1, $2, $3, $4, $5)
    `, [
        ref,
        cafeId,
        menuId,
        upload.mime,
        upload.bytes
    ]);

    return ref;
}

async function getImages(cafeId, rawRefs) {

    const values = Array.isArray(rawRefs)
        ? rawRefs
        : String(rawRefs || "").split(",");

    const refs = [...new Set(
        values.filter(value =>
            typeof value === "string" && REF.test(value)
        )
    )].slice(0, 6);

    if (!refs.length) return {};

    const result = await pool.query(`
        SELECT
            cm.image_ref,
            cm.mime_type,
            cm.image_bytes
        FROM cafe_media cm
        JOIN cafes c
            ON c.cafe_id = cm.cafe_id
        LEFT JOIN menu m
            ON m.id = cm.menu_id
            AND m.cafe_id = cm.cafe_id
        WHERE cm.cafe_id = $1
          AND c.status = 'Active'
          AND cm.image_ref = ANY($2::text[])
          AND (
              (
                  cm.menu_id IS NULL
                  AND c.logo_url = cm.image_ref
              )
              OR
              (
                  cm.menu_id IS NOT NULL
                  AND m.image_url = cm.image_ref
              )
          )
    `, [cafeId, refs]);

    return Object.fromEntries(
        result.rows.map(row => [
            row.image_ref,
            "data:" + row.mime_type + ";base64," +
            row.image_bytes.toString("base64")
        ])
    );
}

module.exports = {
    prepareImage,
    withCafeTransaction,
    saveSelection,
    getImages
};