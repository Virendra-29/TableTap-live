const jwt = require("jsonwebtoken");

// Verify login token
function authenticateToken(req, res, next) {

    const authHeader = req.headers.authorization || "";

    const [scheme, token] = authHeader.split(" ");

    if (scheme !== "Bearer" || !token) {
        return res.status(401).json({
            ok: false,
            message: "Access denied. Please login."
        });
    }

    try {

        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET,
            { algorithms: ["HS256"] }
        );

        req.user = decoded;

        next();

    } catch (error) {

        return res.status(401).json({
            ok: false,
            message: "Invalid or expired session."
        });

    }
}

// Master Admin access
function requireMaster(req, res, next) {

    if (req.user?.role !== "master") {
        return res.status(403).json({
            ok: false,
            message: "Master Admin access required."
        });
    }

    next();
}

// Cafe Owner access
function requireCafe(req, res, next) {

    if (req.user?.role !== "cafe" || !req.user?.cafeId) {
        return res.status(403).json({
            ok: false,
            message: "Cafe Owner access required."
        });
    }

    next();
}

module.exports = {
    authenticateToken,
    requireMaster,
    requireCafe
};