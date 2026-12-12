/* ==================================================
   AEROSENSE API CONFIGURATION
================================================== */

// Backend URLs
const API_CONFIG = {
    local: "http://localhost:1880",
    production: "https://aerosense-backend-ew5e.onrender.com"
};

// Automatically detect environment
const API_BASE_URL = (() => {
    const hostname = window.location.hostname;

    const isLocal =
        hostname === "localhost" ||
        hostname === "127.0.0.1";

    return isLocal
        ? API_CONFIG.local
        : API_CONFIG.production;
})();

// Local storage keys
const TOKEN_KEY = "aerosense_token";
const USER_KEY = "aerosense_user";


/* ==================================================
   TOKEN MANAGEMENT
================================================== */

function getToken() {
    return localStorage.getItem(TOKEN_KEY);
}

function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
}

function redirectToLogin() {
    clearSession();

    const currentPage = window.location.pathname;

    if (!currentPage.endsWith("authentication.html")) {
        window.location.href = "./authentication.html";
    }
}


/* ==================================================
   API REQUEST
================================================== */

async function apiRequest(endpoint, options = {}) {

    const method = options.method || "GET";
    const requiresAuth = options.auth !== false;

    const headers = {
        "Content-Type": "application/json",
        ...options.headers
    };

    // Attach JWT token when authentication is required
    if (requiresAuth) {
        const token = getToken();

        if (!token) {
            redirectToLogin();
            throw new Error("Please log in first.");
        }

        headers.Authorization = `Bearer ${token}`;
    }

    let response;

    try {
        response = await fetch(`${API_BASE_URL}${endpoint}`, {
            method,
            headers,
            body: options.body
        });
    } catch (error) {
        throw new Error(
            "Cannot connect to AeroSense server. Please check your connection."
        );
    }

    // Parse JSON response
    const data = await response.json().catch(() => ({}));

    // Handle expired session
    if (response.status === 401 && requiresAuth) {
        redirectToLogin();
        throw new Error("Session expired. Please log in again.");
    }

    // Handle other HTTP errors
    if (!response.ok) {
        throw new Error(
            data.message || `HTTP Error: ${response.status}`
        );
    }

    return data;
}


/* ==================================================
   GET REQUEST
================================================== */

function apiGet(endpoint, options = {}) {
    return apiRequest(endpoint, {
        ...options,
        method: "GET"
    });
}


/* ==================================================
   POST REQUEST
================================================== */

function apiPost(endpoint, payload, options = {}) {
    return apiRequest(endpoint, {
        ...options,
        method: "POST",
        body: JSON.stringify(payload)
    });
}


/* ==================================================
   API INFORMATION
================================================== */

console.log("AeroSense API initialized");
console.log("Backend:", API_BASE_URL);