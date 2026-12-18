// C++17 backend for the Student Information System.
// Drop-in replacement for api.php + auth.php + common.php: same URLs, same JSON,
// so index.html / login.html / app.js / api.js work unmodified.
#include "httplib.h"
#include "json.hpp"
#include "sqlite3.h"
extern "C" {
#include "crypt_blowfish.h"
}

#ifdef _WIN32
  #include <windows.h>
  #include <bcrypt.h>
#elif defined(__APPLE__)
  #include <mach-o/dyld.h>
#endif

#include <chrono>
#include <cmath>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <mutex>
#include <random>
#include <regex>
#include <stdexcept>
#include <thread>

using json = nlohmann::json;
using httplib::Request;
using httplib::Response;
namespace fs = std::filesystem;

// An error that is sent to the browser as { "error": message }
struct HttpError : std::runtime_error {
    int status;
    HttpError(int s, const std::string& m) : std::runtime_error(m), status(s) {}
};

/* ---------- Random + bcrypt ---------- */

static void random_bytes(void* out, size_t n) {
#ifdef _WIN32
    if (BCryptGenRandom(nullptr, static_cast<PUCHAR>(out), static_cast<ULONG>(n),
                        BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
        throw std::runtime_error("Random generator failed");
#else
    std::ifstream f("/dev/urandom", std::ios::binary);
    if (!f.read(static_cast<char*>(out), static_cast<std::streamsize>(n)))
        throw std::runtime_error("Random generator failed");
#endif
}

static std::string hash_secret(const std::string& secret) {
    char salt_bytes[16], setting[64], out[64];
    random_bytes(salt_bytes, sizeof salt_bytes);
    if (!_crypt_gensalt_blowfish_rn("$2y$", 10, salt_bytes, 16, setting, sizeof setting) ||
        !_crypt_blowfish_rn(secret.c_str(), setting, out, sizeof out))
        throw std::runtime_error("Password hashing failed");
    return out;
}

static bool verify_secret(const std::string& secret, const std::string& hash) {
    char out[64];
    if (!_crypt_blowfish_rn(secret.c_str(), hash.c_str(), out, sizeof out)) return false;
    std::string got(out);
    if (got.size() != hash.size()) return false;
    unsigned char diff = 0; // constant-time compare
    for (size_t i = 0; i < got.size(); ++i) diff |= static_cast<unsigned char>(got[i] ^ hash[i]);
    return diff == 0;
}

// Checked when the username doesn't exist, so both failures take as long
static std::string DUMMY_HASH;

static void slow_down() {
    unsigned n;
    random_bytes(&n, sizeof n);
    std::this_thread::sleep_for(std::chrono::milliseconds(300 + n % 301));
}

static std::pair<std::string, std::string> make_recovery_code() {
    static const char* A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    unsigned char raw[20];
    random_bytes(raw, sizeof raw);
    std::string chars, code;
    for (int i = 0; i < 20; ++i) {
        chars += A[raw[i] & 31];
        if (i && i % 5 == 0) code += '-';
        code += chars.back();
    }
    return {code, hash_secret(chars)};
}

static std::string normalize_recovery_code(const std::string& code) {
    std::string out;
    for (unsigned char c : code) {
        if (c >= 'a' && c <= 'z') out += static_cast<char>(c - 'a' + 'A');
        else if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) out += static_cast<char>(c);
    }
    return out;
}

/* ---------- SQLite ---------- */

static sqlite3* db = nullptr;
static std::mutex db_mutex;

class Stmt {
    sqlite3_stmt* s = nullptr;
    int i = 0;
    void check(int rc) { if (rc != SQLITE_OK) throw std::runtime_error(sqlite3_errmsg(db)); }
public:
    explicit Stmt(const char* sql) { check(sqlite3_prepare_v2(db, sql, -1, &s, nullptr)); }
    ~Stmt() { sqlite3_finalize(s); }
    Stmt(const Stmt&) = delete;
    Stmt& bind(const std::string& v) { check(sqlite3_bind_text(s, ++i, v.c_str(), -1, SQLITE_TRANSIENT)); return *this; }
    Stmt& bind(long long v) { check(sqlite3_bind_int64(s, ++i, v)); return *this; }
    Stmt& bind(const json& v) {
        if (v.is_null())                check(sqlite3_bind_null(s, ++i));
        else if (v.is_string())         bind(v.get<std::string>());
        else if (v.is_number_integer()) bind(v.get<long long>());
        else                            check(sqlite3_bind_double(s, ++i, v.get<double>()));
        return *this;
    }
    bool step() {
        int rc = sqlite3_step(s);
        if (rc == SQLITE_ROW) return true;
        if (rc == SQLITE_DONE) return false;
        throw std::runtime_error(sqlite3_errmsg(db));
    }
    json row() {
        json r = json::object();
        for (int c = 0; c < sqlite3_column_count(s); ++c) {
            auto& v = r[sqlite3_column_name(s, c)];
            switch (sqlite3_column_type(s, c)) {
                case SQLITE_NULL:    v = nullptr; break;
                case SQLITE_INTEGER: v = static_cast<long long>(sqlite3_column_int64(s, c)); break;
                case SQLITE_FLOAT:   v = sqlite3_column_double(s, c); break;
                default:             v = reinterpret_cast<const char*>(sqlite3_column_text(s, c));
            }
        }
        return r;
    }
};

static void exec(const char* sql) {
    char* err = nullptr;
    if (sqlite3_exec(db, sql, nullptr, nullptr, &err) != SQLITE_OK) {
        std::string m = err ? err : "SQLite error";
        sqlite3_free(err);
        throw std::runtime_error(m);
    }
}

static void open_db(const std::string& path) {
    if (sqlite3_open(path.c_str(), &db) != SQLITE_OK)
        throw std::runtime_error("Cannot open database " + path + ": " + sqlite3_errmsg(db));
    exec("CREATE TABLE IF NOT EXISTS students ("
         " id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, age INTEGER,"
         " email TEXT NOT NULL DEFAULT '', major TEXT NOT NULL DEFAULT '',"
         " year INTEGER NOT NULL DEFAULT 1, gpa REAL);"
         "CREATE TABLE IF NOT EXISTS admins ("
         " id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,"
         " password_hash TEXT NOT NULL, recovery_hash TEXT,"
         " created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);"
         "CREATE TABLE IF NOT EXISTS activity ("
         " id INTEGER PRIMARY KEY AUTOINCREMENT, admin TEXT NOT NULL, action TEXT NOT NULL,"
         " details TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);");
}

// Caller must hold db_mutex. A logging problem must never break the real action.
static void log_activity(const std::string& admin, const char* action, const std::string& details) {
    try {
        Stmt q("INSERT INTO activity (admin, action, details) VALUES (?, ?, ?)");
        q.bind(admin).bind(std::string(action)).bind(details).step();
    } catch (const std::exception& e) {
        std::cerr << "Activity log failed: " << e.what() << "\n";
    }
}

// Next free school ID for this year, e.g. 2026-0001
static std::string next_student_no() {
    std::time_t t = std::time(nullptr);
    std::string prefix = std::to_string(std::localtime(&t)->tm_year + 1900) + "-";
    Stmt q("SELECT COALESCE(MAX(CAST(substr(student_no, 6) AS INTEGER)), 0) AS n FROM students "
           "WHERE substr(student_no, 1, 5) = ?");
    q.bind(prefix);
    q.step();
    std::string n = std::to_string(q.row()["n"].get<long long>() + 1);
    if (n.size() < 4) n.insert(0, 4 - n.size(), '0');
    return prefix + n;
}

// Adds the student_no column to databases made by the older version
static void migrate_db() {
    bool has = false;
    {
        Stmt q("PRAGMA table_info(students)");
        while (q.step()) if (q.row()["name"] == "student_no") has = true;
    }
    exec("BEGIN");
    try {
        if (!has) exec("ALTER TABLE students ADD COLUMN student_no TEXT");
        std::vector<long long> missing;
        {
            Stmt q("SELECT id FROM students WHERE student_no IS NULL OR student_no = '' ORDER BY id");
            while (q.step()) missing.push_back(q.row()["id"].get<long long>());
        }
        for (long long id : missing) {
            Stmt u("UPDATE students SET student_no = ? WHERE id = ?");
            u.bind(next_student_no()).bind(id).step();
        }
        exec("CREATE UNIQUE INDEX IF NOT EXISTS students_student_no ON students(student_no COLLATE NOCASE)");
        exec("COMMIT");
    } catch (...) { exec("ROLLBACK"); throw; }
}

/* ---------- Sessions (in memory) ---------- */

struct Session {
    long long admin_id;
    std::string username;
    std::chrono::steady_clock::time_point last_active;
};
static std::map<std::string, Session> sessions;
static std::mutex sessions_mutex;
static const auto SESSION_IDLE = std::chrono::hours(2);

static std::string session_token(const Request& req) {
    std::string cookies = req.get_header_value("Cookie");
    size_t pos = 0;
    while (pos < cookies.size()) {
        size_t end = cookies.find(';', pos);
        if (end == std::string::npos) end = cookies.size();
        size_t start = cookies.find_first_not_of(' ', pos);
        if (start < end && cookies.compare(start, 12, "sis_session=") == 0)
            return cookies.substr(start + 12, end - start - 12);
        pos = end + 1;
    }
    return "";
}

static bool current_session(const Request& req, Session& out) {
    std::lock_guard<std::mutex> lock(sessions_mutex);
    auto it = sessions.find(session_token(req));
    if (it == sessions.end()) return false;
    auto now = std::chrono::steady_clock::now();
    if (now - it->second.last_active > SESSION_IDLE) { sessions.erase(it); return false; }
    it->second.last_active = now;
    out = it->second;
    return true;
}

static Session require_login(const Request& req) {
    Session s;
    if (!current_session(req, s)) throw HttpError(401, "Please log in to continue.");
    return s;
}

static void sign_in(const Request& req, Response& res, long long id, const std::string& username) {
    unsigned char raw[32];
    random_bytes(raw, sizeof raw);
    std::string token;
    for (unsigned char b : raw) { token += "0123456789abcdef"[b >> 4]; token += "0123456789abcdef"[b & 15]; }
    std::lock_guard<std::mutex> lock(sessions_mutex);
    sessions.erase(session_token(req));
    sessions[token] = {id, username, std::chrono::steady_clock::now()};
    res.set_header("Set-Cookie", "sis_session=" + token + "; Path=/; HttpOnly; SameSite=Lax");
}

static void sign_out(const Request& req, Response& res) {
    std::lock_guard<std::mutex> lock(sessions_mutex);
    sessions.erase(session_token(req));
    res.set_header("Set-Cookie", "sis_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
}

/* ---------- Request helpers ---------- */

static void respond(Response& res, const json& data, int status = 200) {
    res.status = status;
    res.set_header("Cache-Control", "no-store");
    res.set_content(data.dump(-1, ' ', false, json::error_handler_t::replace),
                    "application/json; charset=utf-8");
}

static json read_json_body(const Request& req) {
    std::string type = req.get_header_value("Content-Type");
    for (auto& c : type) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    if (type.rfind("application/json", 0) != 0)
        throw HttpError(415, "Content-Type must be application/json");
    json in = json::parse(req.body, nullptr, false);
    return in.is_object() ? in : json::object();
}

static std::string trim(const std::string& s) {
    const char* ws = " \t\n\r\v";
    size_t a = s.find_first_not_of(ws);
    if (a == std::string::npos) return "";
    return s.substr(a, s.find_last_not_of(ws) - a + 1);
}

static std::string raw_string(const json& in, const char* key) {
    auto it = in.find(key);
    return it != in.end() && it->is_string() ? it->get<std::string>() : "";
}

static std::string str_field(const json& in, const char* key) {
    auto it = in.find(key);
    if (it == in.end()) return "";
    if (it->is_string()) return trim(it->get<std::string>());
    if (it->is_number()) return it->dump();
    if (it->is_boolean()) return it->get<bool>() ? "1" : "";
    return "";
}

static size_t utf8_length(const std::string& s) {
    size_t n = 0;
    for (unsigned char c : s) if ((c & 0xC0) != 0x80) ++n;
    return n;
}

// Returns false when the field is empty/missing
static bool number_field(const json& in, const char* key, const char* label, double& out) {
    auto it = in.find(key);
    if (it == in.end() || it->is_null() || (it->is_string() && it->get<std::string>().empty()))
        return false;
    if (it->is_number()) { out = it->get<double>(); return true; }
    if (it->is_string()) {
        static const std::regex numeric(R"(^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$)");
        std::string s = it->get<std::string>();
        if (s.size() < 100 && std::regex_match(s, numeric)) {
            out = std::strtod(s.c_str(), nullptr);
            if (std::isfinite(out)) return true;
        }
    }
    throw HttpError(400, std::string(label) + " must be a number");
}

/* ---------- Students ---------- */

struct Student { std::string student_no, name, email, major; json age, gpa; long long year; };

static Student read_student(const json& in) {
    Student s;
    s.student_no = str_field(in, "student_no");
    static const std::regex no_re("^[A-Za-z0-9-]{1,30}$");
    if (!s.student_no.empty() && !std::regex_match(s.student_no, no_re))
        throw HttpError(400, "Student ID can only use letters, numbers and dashes (max 30)");
    s.name = str_field(in, "name");
    if (s.name.empty()) throw HttpError(400, "Name is required");
    if (utf8_length(s.name) > 100) throw HttpError(400, "Name is too long (max 100 characters)");

    s.email = str_field(in, "email");
    if (utf8_length(s.email) > 150) throw HttpError(400, "Email is too long (max 150 characters)");
    static const std::regex email_re(
        R"(^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$)");
    if (!s.email.empty() && !std::regex_match(s.email, email_re))
        throw HttpError(400, "Email is not valid");

    s.major = str_field(in, "major");
    if (utf8_length(s.major) > 100) throw HttpError(400, "Program/major is too long (max 100 characters)");

    double n;
    s.age = nullptr;
    if (number_field(in, "age", "Age", n)) {
        n = std::trunc(n);
        if (n < 1 || n > 120) throw HttpError(400, "Age must be between 1 and 120");
        s.age = static_cast<long long>(n);
    }
    s.year = 1;
    if (number_field(in, "year", "Year level", n)) {
        n = std::trunc(n);
        if (n < 1 || n > 4) throw HttpError(400, "Year level must be between 1 and 4");
        s.year = static_cast<long long>(n);
    }
    s.gpa = nullptr;
    if (number_field(in, "gpa", "GPA", n)) {
        if (n < 0 || n > 4) throw HttpError(400, "GPA must be between 0 and 4");
        s.gpa = std::round(n * 100) / 100;
    }
    return s;
}

static json find_student(long long id) {
    Stmt q("SELECT * FROM students WHERE id = ?");
    q.bind(id);
    return q.step() ? q.row() : json(nullptr);
}

static void check_student_no_free(const std::string& no, long long except_id) {
    Stmt q("SELECT 1 FROM students WHERE student_no = ? COLLATE NOCASE AND id <> ?");
    q.bind(no).bind(except_id);
    if (q.step()) throw HttpError(409, "Student ID " + no + " is already used");
}

static long long query_id(const Request& req) {
    long long id = std::strtoll(req.get_param_value("id").c_str(), nullptr, 10);
    if (id <= 0) throw HttpError(400, "Missing or invalid id");
    return id;
}

static void students_api(const Request& req, Response& res) {
    const Session who = require_login(req);
    const std::string& m = req.method;
    json in;
    if (m == "POST" || m == "PUT") in = read_json_body(req);
    std::lock_guard<std::mutex> lock(db_mutex);

    if (m == "GET" || m == "HEAD") {
        json list = json::array();
        bool activity = req.has_param("activity");
        Stmt q(activity ? "SELECT * FROM activity ORDER BY id DESC LIMIT 200"
                        : "SELECT * FROM students ORDER BY id ASC");
        while (q.step()) list.push_back(q.row());
        return respond(res, list);
    }
    if (m == "POST") {
        Student s = read_student(in);
        if (s.student_no.empty()) s.student_no = next_student_no();
        check_student_no_free(s.student_no, 0);
        Stmt q("INSERT INTO students (student_no, name, age, email, major, year, gpa) VALUES (?, ?, ?, ?, ?, ?, ?)");
        q.bind(s.student_no).bind(s.name).bind(s.age).bind(s.email).bind(s.major).bind(s.year).bind(s.gpa).step();
        json created = find_student(sqlite3_last_insert_rowid(db));
        log_activity(who.username, "added", s.name + " (" + s.student_no + ")");
        return respond(res, created);
    }
    if (m == "PUT") {
        long long id = query_id(req);
        Student s = read_student(in);
        json old = find_student(id);
        if (old.is_null()) throw HttpError(404, "Student not found");
        if (s.student_no.empty()) s.student_no = old["student_no"].get<std::string>();
        check_student_no_free(s.student_no, id);
        Stmt q("UPDATE students SET student_no=?, name=?, age=?, email=?, major=?, year=?, gpa=? WHERE id=?");
        q.bind(s.student_no).bind(s.name).bind(s.age).bind(s.email).bind(s.major).bind(s.year).bind(s.gpa).bind(id).step();
        json row = find_student(id);
        if (row.is_null()) throw HttpError(404, "Student not found");
        log_activity(who.username, "edited", s.name + " (" + s.student_no + ")");
        return respond(res, row);
    }
    if (m == "DELETE") {
        if (req.get_param_value("all") == "1") {
            exec("DELETE FROM students");
            log_activity(who.username, "cleared", "All students (" + std::to_string(sqlite3_changes(db)) + ")");
            return respond(res, {{"success", true}});
        }
        long long id = query_id(req);
        json old = find_student(id);
        if (old.is_null()) throw HttpError(404, "Student not found");
        Stmt q("DELETE FROM students WHERE id = ?");
        q.bind(id).step();
        log_activity(who.username, "deleted",
                     old["name"].get<std::string>() + " (" + old["student_no"].get<std::string>() + ")");
        return respond(res, {{"success", true}});
    }
    throw HttpError(405, "Method not allowed");
}

/* ---------- Auth ---------- */

static void check_password_rules(const std::string& p) {
    if (p.size() < 8) throw HttpError(400, "Password must be at least 8 characters.");
    if (p.size() > 72) throw HttpError(400, "Password is too long (max 72 characters).");
}

static long long admin_count() {
    Stmt q("SELECT COUNT(*) AS n FROM admins");
    q.step();
    return q.row()["n"].get<long long>();
}

static json find_admin(const std::string& username) {
    std::lock_guard<std::mutex> lock(db_mutex);
    Stmt q("SELECT * FROM admins WHERE username = ?");
    q.bind(username);
    return q.step() ? q.row() : json(nullptr);
}

static void auth_api(const Request& req, Response& res) {
    const std::string& m = req.method;
    if (m == "DELETE") {
        sign_out(req, res);
        return respond(res, {{"success", true}});
    }
    if (m == "GET" || m == "HEAD") {
        Session s;
        bool in = current_session(req, s);
        std::lock_guard<std::mutex> lock(db_mutex);
        return respond(res, {{"loggedIn", in},
                             {"username", in ? json(s.username) : json(nullptr)},
                             {"needsSetup", admin_count() == 0}});
    }
    if (m != "POST") throw HttpError(405, "Method not allowed");

    json in = read_json_body(req);
    std::string action   = raw_string(in, "action");
    std::string username = trim(raw_string(in, "username"));
    std::string password = raw_string(in, "password");

    if (action == "setup") {
        static const char* exists = "An admin account already exists. Please log in.";
        {
            std::lock_guard<std::mutex> lock(db_mutex);
            if (admin_count() > 0) throw HttpError(409, exists);
        }
        static const std::regex name_re("^[A-Za-z0-9_.-]{3,50}$");
        if (!std::regex_match(username, name_re))
            throw HttpError(400, "Username must be 3-50 characters: letters, numbers, dot, dash or underscore.");
        check_password_rules(password);
        std::string hash = hash_secret(password);
        auto code = make_recovery_code();
        long long id;
        {
            std::lock_guard<std::mutex> lock(db_mutex);
            Stmt q("INSERT INTO admins (username, password_hash, recovery_hash) "
                   "SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM admins)");
            q.bind(username).bind(hash).bind(code.second).step();
            if (sqlite3_changes(db) == 0) throw HttpError(409, exists);
            id = sqlite3_last_insert_rowid(db);
        }
        sign_in(req, res, id, username);
        return respond(res, {{"success", true}, {"username", username}, {"recoveryCode", code.first}});
    }

    if (action == "login") {
        json a = find_admin(username);
        bool ok = verify_secret(password, a.is_null() ? DUMMY_HASH : a["password_hash"].get<std::string>());
        if (a.is_null() || !ok) {
            slow_down();
            throw HttpError(401, "Incorrect username or password.");
        }
        sign_in(req, res, a["id"].get<long long>(), a["username"].get<std::string>());
        return respond(res, {{"success", true}, {"username", a["username"]}});
    }

    if (action == "reset") {
        json a = find_admin(username);
        bool usable = !a.is_null() && a["recovery_hash"].is_string();
        bool ok = verify_secret(normalize_recovery_code(raw_string(in, "recoveryCode")),
                                usable ? a["recovery_hash"].get<std::string>() : DUMMY_HASH);
        if (!usable || !ok) {
            slow_down();
            throw HttpError(401, "Incorrect username or recovery code.");
        }
        std::string newPassword = raw_string(in, "newPassword");
        check_password_rules(newPassword);
        std::string hash = hash_secret(newPassword);
        auto code = make_recovery_code();
        {
            std::lock_guard<std::mutex> lock(db_mutex);
            // Matching on the old hash makes the code single-use even with parallel requests
            Stmt q("UPDATE admins SET password_hash = ?, recovery_hash = ? WHERE id = ? AND recovery_hash = ?");
            q.bind(hash).bind(code.second).bind(a["id"]).bind(a["recovery_hash"]).step();
            if (sqlite3_changes(db) == 0) throw HttpError(401, "Incorrect username or recovery code.");
        }
        return respond(res, {{"success", true}, {"username", a["username"]}, {"recoveryCode", code.first}});
    }

    if (action == "change_password") {
        Session s = require_login(req);
        json a = find_admin(s.username);
        if (a.is_null() || a["id"].get<long long>() != s.admin_id)
            throw HttpError(401, "Please log in to continue.");
        if (!verify_secret(password, a["password_hash"].get<std::string>())) {
            slow_down();
            throw HttpError(403, "Current password is incorrect.");
        }
        std::string newPassword = raw_string(in, "newPassword");
        check_password_rules(newPassword);
        std::string hash = hash_secret(newPassword);
        {
            std::lock_guard<std::mutex> lock(db_mutex);
            Stmt q("UPDATE admins SET password_hash = ? WHERE id = ?");
            q.bind(hash).bind(s.admin_id).step();
            log_activity(s.username, "password", "Changed their password");
        }
        {   // sign out this admin everywhere else
            std::lock_guard<std::mutex> lock(sessions_mutex);
            const std::string mine = session_token(req);
            for (auto it = sessions.begin(); it != sessions.end();)
                if (it->second.admin_id == s.admin_id && it->first != mine) it = sessions.erase(it);
                else ++it;
        }
        return respond(res, {{"success", true}});
    }

    if (action == "new_recovery_code") {
        Session s = require_login(req);
        json a = find_admin(s.username);
        if (a.is_null() || a["id"].get<long long>() != s.admin_id)
            throw HttpError(401, "Please log in to continue.");
        if (!verify_secret(password, a["password_hash"].get<std::string>())) {
            slow_down();
            throw HttpError(403, "Incorrect password.");
        }
        auto code = make_recovery_code();
        std::lock_guard<std::mutex> lock(db_mutex);
        Stmt q("UPDATE admins SET recovery_hash = ? WHERE id = ?");
        q.bind(code.second).bind(s.admin_id).step();
        return respond(res, {{"success", true}, {"recoveryCode", code.first}});
    }

    throw HttpError(400, "Unknown action");
}

/* ---------- Startup ---------- */

static fs::path exe_dir() {
#ifdef _WIN32
    wchar_t buf[MAX_PATH];
    GetModuleFileNameW(nullptr, buf, MAX_PATH);
    return fs::path(buf).parent_path();
#elif defined(__APPLE__)
    char buf[4096]; uint32_t size = sizeof buf;
    if (_NSGetExecutablePath(buf, &size) == 0) return fs::weakly_canonical(buf).parent_path();
    return fs::current_path();
#else
    return fs::read_symlink("/proc/self/exe").parent_path();
#endif
}

// Loads a file made by the "Export JSON" button. All-or-nothing.
static int import_students(const std::string& file) {
    std::ifstream f(file);
    if (!f) throw std::runtime_error("Cannot open " + file);
    json list = json::parse(f);
    if (!list.is_array()) throw std::runtime_error("Expected a JSON array of students");
    exec("BEGIN");
    try {
        for (auto& item : list) {
            Student s = read_student(item);
            json id = item.value("id", json(nullptr));
            if (s.student_no.empty()) s.student_no = next_student_no();
            Stmt q("INSERT INTO students (id, student_no, name, age, email, major, year, gpa) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
            q.bind(id).bind(s.student_no).bind(s.name).bind(s.age).bind(s.email).bind(s.major).bind(s.year).bind(s.gpa).step();
        }
        exec("COMMIT");
    } catch (...) { exec("ROLLBACK"); throw; }
    std::cout << "Imported " << list.size() << " students.\n";
    return 0;
}

int main(int argc, char** argv) {
    try {
        int port = 8080;
        std::string host = "127.0.0.1";
        std::string db_path = (exe_dir() / "students.db").string();
        std::string pub = (exe_dir() / "public").string();
        std::string import_file;
        for (int i = 1; i < argc; i += 2) {
            std::string k = argv[i];
            if (i + 1 >= argc) throw std::runtime_error("Missing value after " + k);
            std::string v = argv[i + 1];
            if (k == "--port") port = std::stoi(v);
            else if (k == "--host") host = v;
            else if (k == "--db") db_path = v;
            else if (k == "--public") pub = v;
            else if (k == "--import") import_file = v;
            else throw std::runtime_error("Unknown option " + k);
        }

        open_db(db_path);
        migrate_db();
        if (!import_file.empty()) return import_students(import_file);
        DUMMY_HASH = hash_secret("not a real password");

        httplib::Server server;
        server.set_payload_max_length(1024 * 1024);
#ifdef _WIN32
        // don't let a second copy silently share the port
        server.set_socket_options([](socket_t sock) {
            int on = 1;
            setsockopt(sock, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char*>(&on), sizeof on);
        });
#else
        server.set_socket_options([](socket_t sock) {
            int on = 1;
            setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
        });
#endif
        auto route = [&](const char* path, void (*fn)(const Request&, Response&)) {
            auto h = [fn](const Request& req, Response& res) {
                try { fn(req, res); }
                catch (const HttpError& e) { respond(res, {{"error", e.what()}}, e.status); }
                catch (const std::exception& e) {
                    std::cerr << "Server error: " << e.what() << "\n";
                    respond(res, {{"error", "Server error. See the server window for details."}}, 500);
                }
            };
            server.Get(path, h); server.Post(path, h); server.Put(path, h);
            server.Delete(path, h); server.Patch(path, h);
        };
        route("/api.php", students_api);
        route("/auth.php", auth_api);

        if (!server.set_mount_point("/", pub))
            throw std::runtime_error("Cannot find the website folder: " + pub);

        if (!server.bind_to_port(host, port))
            throw std::runtime_error("Port " + std::to_string(port) + " is busy. Try: --port 8081");
        std::cout << "Student Information System\n"
                  << "  Open:     http://localhost:" << port << "/\n"
                  << "  Database: " << db_path << "\n"
                  << "  Press Ctrl+C to stop." << std::endl;
        server.listen_after_bind();
    } catch (const std::exception& e) {
        std::cerr << "Error: " << e.what() << "\n";
        return 1;
    }
}
