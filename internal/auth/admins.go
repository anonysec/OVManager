package auth

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/anonysec/OVManager/internal/audit"
)

// Admin accounts all share the same role. is_owner marks only the primary
// account used by first-run claim and CLI recovery.
type adminAccount struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Primary  bool   `json:"is_owner"`
}

func (s *Service) mountAdmins(mux *http.ServeMux) {
	mux.HandleFunc("GET /admins", s.RequireUser(s.listAdmins))
	mux.HandleFunc("POST /admins", s.RequireUser(s.createAdmin))
	mux.HandleFunc("DELETE /admins/{id}", s.RequireUser(s.deleteAdmin))
}

func (s *Service) listAdmins(w http.ResponseWriter, r *http.Request) {
	rows, err := s.DB().Query(`SELECT id, username, is_owner FROM Admin ORDER BY id`)
	if err != nil {
		writeDetail(w, http.StatusInternalServerError, "Could not list administrators")
		return
	}
	defer rows.Close()
	out := []adminAccount{}
	for rows.Next() {
		var a adminAccount
		var primary int64
		if rows.Scan(&a.ID, &a.Username, &primary) == nil {
			a.Primary = primary != 0
			out = append(out, a)
		}
	}
	writeJSON(w, http.StatusOK, Response{Success: true, Msg: "Administrators", Data: out})
}

func (s *Service) createAdmin(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeDetail(w, http.StatusBadRequest, "Invalid request")
		return
	}
	username := strings.TrimSpace(req.Username)
	if n := len([]rune(username)); n < 3 || n > 64 {
		writeDetail(w, http.StatusUnprocessableEntity, "Username must be 3..64 characters")
		return
	}
	if len(req.Password) < 8 {
		writeDetail(w, http.StatusUnprocessableEntity, "Password must be at least 8 characters")
		return
	}
	var exists int
	_ = s.DB().QueryRow(`SELECT COUNT(*) FROM Admin WHERE LOWER(username) = LOWER(?)`, username).Scan(&exists)
	if exists > 0 {
		writeDetail(w, http.StatusConflict, "An administrator with this username already exists")
		return
	}
	hash, err := HashPassword(req.Password)
	if err != nil {
		writeDetail(w, http.StatusInternalServerError, "Could not hash the password")
		return
	}
	res, err := s.DB().Exec(`INSERT INTO Admin (username, password, is_owner, role) VALUES (?, ?, 0, 'admin')`, username, hash)
	if err != nil {
		writeDetail(w, http.StatusConflict, "An administrator with this username already exists")
		return
	}
	id, _ := res.LastInsertId()
	audit.Record(s.DB(), s.actor(r), "Admin.Create", "warning", "Administrator created.", map[string]any{"target": username})
	writeJSON(w, http.StatusOK, Response{Success: true, Msg: "Administrator created", Data: adminAccount{ID: id, Username: username}})
}

func (s *Service) deleteAdmin(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeDetail(w, http.StatusBadRequest, "Invalid administrator")
		return
	}
	me, _ := s.CurrentUser(r)
	var username string
	var primary int64
	if err := s.DB().QueryRow(`SELECT username, is_owner FROM Admin WHERE id = ?`, id).Scan(&username, &primary); err != nil {
		writeDetail(w, http.StatusNotFound, "Administrator not found")
		return
	}
	if username == me.Username {
		writeDetail(w, http.StatusConflict, "You cannot delete your own account")
		return
	}
	tx, err := s.DB().Begin()
	if err != nil {
		writeDetail(w, http.StatusInternalServerError, "Could not delete the administrator")
		return
	}
	defer func() { _ = tx.Rollback() }()
	// The subquery makes the last-admin guard atomic with the delete, so two
	// concurrent deletes cannot empty the table.
	res, err := tx.Exec(`DELETE FROM Admin WHERE id = ? AND (SELECT COUNT(*) FROM Admin WHERE id <> ?) > 0`, id, id)
	if err != nil {
		writeDetail(w, http.StatusInternalServerError, "Could not delete the administrator")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeDetail(w, http.StatusConflict, "At least one administrator must remain")
		return
	}
	if primary != 0 {
		if _, err := tx.Exec(`UPDATE Admin SET is_owner = 1 WHERE id = (SELECT id FROM Admin ORDER BY id LIMIT 1)`); err != nil {
			writeDetail(w, http.StatusInternalServerError, "Could not promote the next administrator")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeDetail(w, http.StatusInternalServerError, "Could not delete the administrator")
		return
	}
	s.RevokeUserSessions(username)
	audit.Record(s.DB(), me.Username, "Admin.Delete", "warning", "Administrator deleted.", map[string]any{"target": username})
	writeJSON(w, http.StatusOK, Response{Success: true, Msg: "Administrator deleted"})
}

func (s *Service) actor(r *http.Request) string {
	if me, ok := s.CurrentUser(r); ok {
		return me.Username
	}
	return "system"
}
