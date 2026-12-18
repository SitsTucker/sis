// api.js — talks to the PHP/MySQL backend (api.php for students, auth.php for login)

// One place that sends the request and turns every kind of failure into a
// readable Error message (shown in the toast).
// A 401 ("not logged in") sends the browser to the login page, except for the
// login calls themselves (authRedirect: false).
async function apiRequest(url, options, { authRedirect = true } = {}) {
    let res;
    try {
        res = await fetch(url, options);
    } catch (err) {
        throw new Error(
            'Cannot reach the server. Open this page through your local server ' +
            '(e.g. http://localhost/your-folder/), not by double-clicking the file.'
        );
    }

    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch (err) {
        // Not JSON, e.g. PHP isn't running or a PHP error page came back
    }

    if (res.status === 401 && authRedirect) {
        window.location.replace('login.html');
        throw new Error('Please log in to continue.');
    }
    if (!res.ok) {
        throw new Error((json && json.error) || `Request failed (${res.status})`);
    }
    if (json === null) {
        throw new Error(
            'The server did not return valid data. Make sure PHP and MySQL are running ' +
            'and that database.sql has been imported.'
        );
    }
    return json;
}

// Copies the text inside `element` to the clipboard and selects it, so the
// person can still press Ctrl+C if copying is blocked (e.g. on plain http://).
// Resolves to true when the copy worked.
async function copyElementText(element) {
    const text = element.textContent;
    try {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    } catch (err) { /* selecting is only a convenience */ }

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
        return document.execCommand('copy');
    } catch (err) {
        return false;
    }
}

// Adds an eye button to every password field on the page
document.querySelectorAll('input[type="password"]').forEach(input => {
    const wrap = document.createElement('div');
    wrap.className = 'pw-wrap';
    input.before(wrap);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle';
    const set = show => {
        input.type = show ? 'text' : 'password';
        btn.textContent = show ? '🙈' : '👁';
        btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    };
    btn.addEventListener('click', () => set(input.type === 'password'));
    set(false);
    wrap.append(input, btn);
});

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const NO_REDIRECT = { authRedirect: false };

const API = {
    /* ----- students (admin only) ----- */
    list() {
        return apiRequest('api.php');
    },

    activity() {
        return apiRequest('api.php?activity=1');
    },

    create(data) {
        return apiRequest('api.php', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify(data),
        });
    },

    update(id, data) {
        return apiRequest(`api.php?id=${encodeURIComponent(id)}`, {
            method: 'PUT',
            headers: JSON_HEADERS,
            body: JSON.stringify(data),
        });
    },

    async remove(id) {
        await apiRequest(`api.php?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        return true;
    },

    async clearAll() {
        await apiRequest('api.php?all=1', { method: 'DELETE' });
        return true;
    },

    /* ----- admin login ----- */

    // → { loggedIn, username, needsSetup }
    session() {
        return apiRequest('auth.php', undefined, NO_REDIRECT);
    },

    login(username, password) {
        return apiRequest('auth.php', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ action: 'login', username, password }),
        }, NO_REDIRECT);
    },

    // Creates the very first admin account (only works while none exists)
    setup(username, password) {
        return apiRequest('auth.php', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ action: 'setup', username, password }),
        }, NO_REDIRECT);
    },

    // "Forgot password": sets a new password using the admin's recovery code.
    // → { success, username, recoveryCode }  (recoveryCode is a NEW code to save)
    resetPassword(username, recoveryCode, newPassword) {
        return apiRequest('auth.php', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ action: 'reset', username, recoveryCode, newPassword }),
        }, NO_REDIRECT);
    },

    // Logged-in admin replaces their recovery code (needs the current password).
    // → { success, recoveryCode }
    newRecoveryCode(password) {
        return apiRequest('auth.php', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ action: 'new_recovery_code', password }),
        });
    },

    changePassword(password, newPassword) {
        return apiRequest('auth.php', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ action: 'change_password', password, newPassword }),
        });
    },

    async logout() {
        await apiRequest('auth.php', { method: 'DELETE' }, NO_REDIRECT);
        return true;
    },
};