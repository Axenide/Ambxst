package compositor

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"ambxst/backend/pkg/ipc"
)

// Service exposes the TOML generator + axctl process supervisor over
// JSON-RPC. Render/write keep the historical signature for backwards
// compatibility with QML callers; state/dispatch/subscribe are the new
// surface for managing the live axctl children owned by the daemon.
type Service struct {
	paths PathResolver
	mgr   *Manager

	// gameModeFn reports whether GameMode is active. Every rendered TOML
	// is normalized through it so a user edit during GameMode persists
	// the user's values without leaking them into the live compositor.
	gameModeFn func() bool
}

// PathResolver is the minimal surface the service needs from *paths.Paths.
// Defined as an interface so tests can stub the TOML path without bringing
// in the full paths package.
type PathResolver interface {
	AxctlToml() string
}

// PathFunc adapts a plain function to the PathResolver interface.
type PathFunc func() string

func (f PathFunc) AxctlToml() string { return f() }

// NewService constructs the compositor service. When p is non-nil, a
// Manager is attached so state/dispatch/subscribe are available.
func NewService(p PathResolver) *Service {
	s := &Service{paths: p}
	if p != nil {
		s.mgr = NewManager(p)
	}
	return s
}

// Manager returns the underlying process supervisor. Returns nil when the
// service was constructed without a path resolver.
func (s *Service) Manager() *Manager { return s.mgr }

func (s *Service) Register(srv *ipc.Server) {
	methods := map[string]ipc.HandlerFunc{
		"render": s.render,
		"write":  s.write,
	}
	if s.mgr != nil {
		methods["state"] = s.state
		methods["dispatch"] = s.dispatch
		methods["eval"] = s.eval
	}
	srv.Register(&ipc.Service{
		Name:      "compositor",
		Methods:   methods,
		Subscribe: s.subscribe,
	})
	if s.mgr != nil {
		srv.Register(&ipc.Service{
			Name: "axctl",
			Methods: map[string]ipc.HandlerFunc{
				"call": s.callAxctl,
			},
			Subscribe: s.subscribeAxctl,
		})
	}
}

// SetGameModeFn wires the GameMode state provider. Safe to leave unset;
// the TOML then always renders with the user's values.
func (s *Service) SetGameModeFn(fn func() bool) {
	s.gameModeFn = fn
}

func (s *Service) gameMode() bool {
	return s.gameModeFn != nil && s.gameModeFn()
}

// render returns the generated TOML without writing it to disk. Useful
// for unit tests, dry-runs, and clients that prefer to write themselves.
func (s *Service) render(params json.RawMessage) (any, error) {
	var in Input
	if err := json.Unmarshal(params, &in); err != nil {
		return nil, fmt.Errorf("compositor.render: %w", err)
	}
	return map[string]any{"toml": Render(in, s.gameMode())}, nil
}

// write renders and atomically writes the TOML to the canonical path.
// The daemon's caller doesn't need a lock here because the service
// serializes Render() (pure) and the rename is atomic; concurrent writes
// just produce whichever result was last flushed.
func (s *Service) write(params json.RawMessage) (any, error) {
	var in Input
	if err := json.Unmarshal(params, &in); err != nil {
		return nil, fmt.Errorf("compositor.write: %w", err)
	}
	content := Render(in, s.gameMode())
	var path string
	if s.paths != nil {
		path = s.paths.AxctlToml()
	} else {
		path = defaultTomlPath()
	}
	if err := atomicWrite(path, []byte(content)); err != nil {
		return nil, fmt.Errorf("compositor.write: %w", err)
	}
	return map[string]any{"ok": true, "path": path}, nil
}

func (s *Service) state(_ json.RawMessage) (any, error) {
	if s.mgr == nil {
		return nil, fmt.Errorf("compositor: process manager not initialized")
	}
	st := s.mgr.State()
	return map[string]any{
		"windows":       st.Windows,
		"workspaces":    st.Workspaces,
		"monitors":      st.Monitors,
		"overview_open": st.OverviewOpen,
	}, nil
}

func (s *Service) dispatch(params json.RawMessage) (any, error) {
	if s.mgr == nil {
		return nil, fmt.Errorf("compositor: process manager not initialized")
	}
	var p struct {
		Args []string `json:"args"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, err
	}
	out, code, err := s.mgr.Dispatch(p.Args)
	return map[string]any{
		"stdout":    out,
		"exit_code": code,
		"error":     errString(err),
	}, nil
}

// eval runs a Hyprland Lua expression through axctl's raw-batch wrapper
// (which itself shells out to `hyprctl eval <expr>`). The QML side sends
// `hl.config({...})` updates here so live changes apply immediately
// without waiting on the TOML watcher.
func (s *Service) eval(params json.RawMessage) (any, error) {
	if s.mgr == nil {
		return nil, fmt.Errorf("compositor: process manager not initialized")
	}
	var p struct {
		Expression string `json:"expression"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, fmt.Errorf("compositor.eval: %w", err)
	}
	out, code, err := s.mgr.Eval(p.Expression)
	return map[string]any{
		"stdout":    out,
		"exit_code": code,
		"error":     errString(err),
	}, nil
}

func (s *Service) subscribe(sub *ipc.Subscriber) {
	if s.mgr == nil {
		return
	}
	ch, cancel := s.mgr.Subscribe()
	go func() {
		defer cancel()
		for {
			select {
			case update, ok := <-ch:
				if !ok {
					return
				}
				if update.State == nil {
					continue
				}
				st := update.State
				sub.Send("compositor.state", map[string]any{
					"windows":       st.Windows,
					"workspaces":    st.Workspaces,
					"monitors":      st.Monitors,
					"overview_open": st.OverviewOpen,
				})
			case <-sub.StopCh():
				return
			}
		}
	}()
}

func (s *Service) callAxctl(params json.RawMessage) (any, error) {
	var request struct {
		Method string `json:"method"`
		Params any    `json:"params"`
	}
	if err := json.Unmarshal(params, &request); err != nil {
		return nil, fmt.Errorf("axctl.call: %w", err)
	}
	if request.Method == "" {
		return nil, fmt.Errorf("axctl.call: method is required")
	}
	if request.Params == nil {
		request.Params = map[string]any{}
	}
	return s.mgr.Call(request.Method, request.Params)
}

func (s *Service) subscribeAxctl(sub *ipc.Subscriber) {
	ch, cancel := s.mgr.subscribe(true)
	go func() {
		defer cancel()
		for {
			select {
			case update, ok := <-ch:
				if !ok {
					return
				}
				if update.Method == "" {
					continue
				}
				service := "axctl.event"
				switch update.Method {
				case "Event.ApplicationsChanged":
					service = "applications.changed"
				case "Event.NotificationReceived":
					service = "notifications.received"
				case "Event.NotificationActionInvoked":
					service = "notifications.action"
				case "Event.NotificationClosed":
					service = "notifications.closed"
				case "Event.NotificationDeleted":
					service = "notifications.deleted"
				case "Event.NotificationHistoryCleared":
					service = "notifications.cleared"
				case "Event.NotificationDNDChanged":
					service = "notifications.dnd"
				case "Event.TrayChanged":
					service = "tray.changed"
				case "Event.TrayItemRemoved":
					service = "tray.removed"
				case "Event.IconThemeChanged":
					service = "icons.changed"
				case mediaReady, mediaUnavailable:
					sub.Send(update.Method, nil)
					continue
				case "Event.MediaPlayerAdded":
					sub.Send("media.added", update.Params)
					continue
				case "Event.MediaPlayerRemoved":
					sub.Send("media.removed", update.Params)
					continue
				case "Event.MediaPlayerChanged":
					sub.Send("media.changed", update.Params)
					continue
				case "Event.MediaSeeked":
					sub.Send("media.seeked", update.Params)
					continue
				}
				var data any
				if len(update.Params) > 0 {
					if err := json.Unmarshal(update.Params, &data); err != nil {
						data = map[string]any{"raw": string(update.Params)}
					}
				}
				sub.Send(service, data)
			case <-sub.StopCh():
				return
			}
		}
	}()
}

func defaultTomlPath() string {
	dir := os.Getenv("XDG_DATA_HOME")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			home = "/tmp"
		}
		dir = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(dir, "ambxst", "axctl.toml")
}

// atomicWrite persists the TOML by truncating and rewriting it in place
// rather than going through a tmp-file + rename. The classic tmp+rename
// pattern is atomic at the syscall level, but it creates a new inode and
// (under Linux inotify) invalidates any fsnotify watch on the original
// path — which is exactly how axctl's TOML watcher tracks changes. The
// watcher receives IN_DELETE_SELF + IN_IGNORED on rename, then silently
// drops every subsequent change to the file. Net effect: Hyprland's
// generated hyprland.lua never gets refreshed, the live IPC dispatch is
// the only thing keeping settings current, and persistence across an
// ambxst restart is lost.
//
// Rewriting in place keeps the inode stable so fsnotify emits IN_MODIFY
// and axctl's reload pipeline (TOML → regenerate hyprland.{lua,conf} →
// hyprctl reload) keeps working. The trade-off is a brief window during
// the write where a concurrent reader could see a partially-written
// file; for a small TOML that just means the go-toml decoder fails and
// axctl keeps the previous config until the next write completes.
func atomicWrite(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
