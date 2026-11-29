package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

type block struct {
	ID      string    `json:"id"`
	TaskID  string    `json:"taskId"`
	StartAt time.Time `json:"startAt"`
	EndAt   time.Time `json:"endAt"`
}

const blockColumns = `id, task_id, start_at, end_at`

// Upper bounds that keep a typo from creating absurd rows or queries.
const (
	maxBlockLength = 24 * time.Hour
	maxRangeLength = 8 * 24 * time.Hour
)

func scanBlock(row pgx.Row) (block, error) {
	var b block
	err := row.Scan(&b.ID, &b.TaskID, &b.StartAt, &b.EndAt)
	return b, err
}

// parseRange reads the required ?from=&to= RFC3339 query params.
func parseRange(w http.ResponseWriter, r *http.Request) (time.Time, time.Time, bool) {
	from, err1 := time.Parse(time.RFC3339, r.URL.Query().Get("from"))
	to, err2 := time.Parse(time.RFC3339, r.URL.Query().Get("to"))
	if err1 != nil || err2 != nil {
		writeError(w, http.StatusBadRequest, "from and to must be RFC3339 timestamps")
		return time.Time{}, time.Time{}, false
	}
	if !to.After(from) || to.Sub(from) > maxRangeLength {
		writeError(w, http.StatusBadRequest, "to must be after from, within 8 days")
		return time.Time{}, time.Time{}, false
	}
	return from, to, true
}

func validBlockInterval(w http.ResponseWriter, start, end time.Time) bool {
	if start.IsZero() || end.IsZero() || !end.After(start) {
		writeError(w, http.StatusBadRequest, "startAt and endAt must be a valid interval")
		return false
	}
	if end.Sub(start) > maxBlockLength {
		writeError(w, http.StatusBadRequest, "a block can be at most 24 hours long")
		return false
	}
	return true
}

func (s *server) handleListBlocks(w http.ResponseWriter, r *http.Request) {
	from, to, ok := parseRange(w, r)
	if !ok {
		return
	}

	rows, err := s.db.pool.Query(r.Context(),
		`select `+blockColumns+` from einding.blocks
		 where start_at < $2 and end_at > $1
		 order by start_at asc`,
		from, to,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list blocks")
		return
	}
	defer rows.Close()

	blocks := []block{}
	for rows.Next() {
		b, err := scanBlock(rows)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to read blocks")
			return
		}
		blocks = append(blocks, b)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list blocks")
		return
	}

	writeJSON(w, http.StatusOK, blocks)
}

func (s *server) handleCreateBlock(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TaskID  string    `json:"taskId"`
		StartAt time.Time `json:"startAt"`
		EndAt   time.Time `json:"endAt"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !validBlockInterval(w, body.StartAt, body.EndAt) {
		return
	}

	b, err := scanBlock(s.db.pool.QueryRow(r.Context(),
		`insert into einding.blocks (task_id, start_at, end_at)
		 values ($1, $2, $3)
		 returning `+blockColumns,
		body.TaskID, body.StartAt, body.EndAt,
	))
	if err != nil {
		switch pgErrorCode(err) {
		case pgForeignKeyViolation:
			writeError(w, http.StatusNotFound, "task not found")
		case pgInvalidTextRepresentation:
			writeError(w, http.StatusBadRequest, "invalid task id")
		default:
			writeError(w, http.StatusInternalServerError, "failed to create block")
		}
		return
	}

	writeJSON(w, http.StatusCreated, b)
}

func (s *server) handleUpdateBlock(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	var body struct {
		StartAt time.Time `json:"startAt"`
		EndAt   time.Time `json:"endAt"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !validBlockInterval(w, body.StartAt, body.EndAt) {
		return
	}

	b, err := scanBlock(s.db.pool.QueryRow(r.Context(),
		`update einding.blocks set start_at = $1, end_at = $2
		 where id = $3
		 returning `+blockColumns,
		body.StartAt, body.EndAt, id,
	))
	if err != nil {
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			writeError(w, http.StatusNotFound, "block not found")
		case pgErrorCode(err) == pgInvalidTextRepresentation:
			writeError(w, http.StatusBadRequest, "invalid block id")
		default:
			writeError(w, http.StatusInternalServerError, "failed to update block")
		}
		return
	}

	writeJSON(w, http.StatusOK, b)
}

func (s *server) handleDeleteBlock(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")

	tag, err := s.db.pool.Exec(r.Context(), `delete from einding.blocks where id = $1`, id)
	if err != nil {
		if pgErrorCode(err) == pgInvalidTextRepresentation {
			writeError(w, http.StatusBadRequest, "invalid block id")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to delete block")
		return
	}
	if tag.RowsAffected() == 0 {
		writeError(w, http.StatusNotFound, "block not found")
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// handleListSessionsInRange returns every task's sessions overlapping
// [from, to) — what the day timeline draws as "actually done".
func (s *server) handleListSessionsInRange(w http.ResponseWriter, r *http.Request) {
	from, to, ok := parseRange(w, r)
	if !ok {
		return
	}

	rows, err := s.db.pool.Query(r.Context(),
		`select id, task_id, started_at, ended_at, duration_seconds
		 from einding.sessions
		 where started_at < $2 and ended_at > $1
		 order by started_at asc
		 limit 2000`,
		from, to,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list sessions")
		return
	}
	defer rows.Close()

	sessions := []session{}
	for rows.Next() {
		var sess session
		if err := rows.Scan(&sess.ID, &sess.TaskID, &sess.StartedAt, &sess.EndedAt, &sess.DurationSeconds); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to read sessions")
			return
		}
		sessions = append(sessions, sess)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list sessions")
		return
	}

	writeJSON(w, http.StatusOK, sessions)
}
