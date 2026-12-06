package screenshot

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"ambxst/backend/internal/screenshot"
	"ambxst/backend/pkg/axmon"
	"ambxst/backend/pkg/capture"
	"ambxst/backend/pkg/ipc"
	"ambxst/backend/pkg/paths"

	"golang.org/x/sys/unix"
)

type Service struct {
	paths *paths.Paths
	mu    sync.Mutex
	// copyFn routes clipboard copies through the clipboard service
	// (native data-control owner); wired by the daemon at boot.
	copyFn func(path, mime string) error
}

func NewService(p *paths.Paths) *Service {
	return &Service{paths: p}
}

// SetClipboardCopy wires the clipboard copy path (daemon boot).
func (s *Service) SetClipboardCopy(fn func(path, mime string) error) {
	s.copyFn = fn
}

func (s *Service) Register(srv *ipc.Server) {
	srv.Register(&ipc.Service{
		Name: "screenshot",
		Methods: map[string]ipc.HandlerFunc{
			"frame":   s.frame,
			"capture": s.capture,
			"release": s.release,
			"list":    s.list,
			"dir":     s.dir,
		},
	})
}

type frameParams struct {
	Output string `json:"output"`
	Cursor bool   `json:"cursor"`
}

// frame captures a full output, writes it to a private per-user directory
// for the QML freeze overlay and retains the buffer in the freeze session
// so later captures crop from it instead of the live screen.
func (s *Service) frame(params json.RawMessage) (any, error) {
	var p frameParams
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, err
	}
	if p.Output == "" {
		return nil, fmt.Errorf("output is required")
	}

	result, closer, err := capture.FrameRetained(p.Output, p.Cursor)
	if err != nil {
		return nil, err
	}

	dir, err := s.frameDir()
	if err != nil {
		closer()
		return nil, err
	}
	outPath := filepath.Join(dir, fmt.Sprintf("ambxst_frame_%s.png", p.Output))
	if err := writeFramePNG(result, outPath); err != nil {
		closer()
		return nil, err
	}

	capture.StoreSessionFrame(p.Output, result, closer)

	return map[string]any{
		"path":   outPath,
		"width":  result.Buffer.Width,
		"height": result.Buffer.Height,
	}, nil
}

func (s *Service) release(_ json.RawMessage) (any, error) {
	capture.ReleaseSession()
	return map[string]any{"released": true}, nil
}

// frameDir returns the private per-user directory that hosts freeze
// frames. A freeze frame is a full screen capture, so it must not sit in
// the world-shared temp directory under a predictable name: there it is
// readable by every local user, and a symlink planted at the predictable
// path makes the write follow it. The directory is created owner-only and
// tightened again in case it already exists with looser permissions.
func (s *Service) frameDir() (string, error) {
	dir := s.paths.RuntimeDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", err
	}
	return dir, nil
}

type captureParams struct {
	Mode      string `json:"mode"`
	Output    string `json:"output"`
	X         int    `json:"x"`
	Y         int    `json:"y"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	OriginX   int    `json:"originX"`
	OriginY   int    `json:"originY"`
	HasOrigin bool   `json:"hasOrigin"`
	Clipboard bool   `json:"clipboard"`
	Filename  string `json:"filename"`
	OutPath   string `json:"outPath"`
}

// capture saves screenshots using logical global coordinates, with an optional selector origin.
func (s *Service) capture(params json.RawMessage) (any, error) {
	var p captureParams
	if err := json.Unmarshal(params, &p); err != nil {
		return nil, err
	}

	var result *screenshot.CaptureResult
	var closer func()
	var err error

	switch p.Mode {
	case "region":
		if p.HasOrigin {
			result, closer, err = capture.RegionWithOrigin(p.Output, p.X, p.Y, p.Width, p.Height, p.OriginX, p.OriginY, false)
		} else {
			result, closer, err = capture.Region(p.Output, p.X, p.Y, p.Width, p.Height, false)
		}
	case "output", "screen", "fullscreen":
		name := p.Output
		if name == "" && (p.Mode == "screen" || p.Mode == "fullscreen") {
			monitors, lerr := axmon.List()
			if lerr != nil {
				return nil, lerr
			}
			if m, ok := axmon.Focused(monitors); ok {
				name = m.Name
			}
		}
		if name == "" {
			return nil, fmt.Errorf("no output available")
		}
		result, closer, err = capture.OutputFrame(name, false)
	default:
		return nil, fmt.Errorf("unknown mode %q", p.Mode)
	}
	if err != nil {
		return nil, err
	}
	defer closer()

	var outPath string
	var w, h int
	if p.OutPath != "" {
		outPath = p.OutPath
		if err := writePNG(result, outPath); err != nil {
			return nil, err
		}
		w, h = result.Buffer.Width, result.Buffer.Height
	} else {
		outPath, w, h, err = s.saveCapture(result, p.Filename)
		if err != nil {
			return nil, err
		}
	}

	if p.Clipboard && s.copyFn != nil {
		_ = s.copyFn(outPath, "image/png")
	}

	return map[string]any{"path": outPath, "width": w, "height": h}, nil
}

// list returns monitor geometry from axctl plus wayland-reported scale info.
func (s *Service) list(_ json.RawMessage) (any, error) {
	monitors, err := axmon.List()
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(monitors))
	for _, m := range monitors {
		out = append(out, map[string]any{
			"name":      m.Name,
			"x":         m.X(),
			"y":         m.Y(),
			"width":     m.Width,
			"height":    m.Height,
			"scale":     m.EffectiveScale(),
			"transform": m.Transform(),
			"focused":   m.IsFocused,
		})
	}
	return map[string]any{"outputs": out}, nil
}

func (s *Service) dir(_ json.RawMessage) (any, error) {
	dir := screenshotsDir(s.paths)
	return map[string]any{"dir": dir}, nil
}

func writePNG(result *screenshot.CaptureResult, outPath string) error {
	f, err := os.Create(outPath)
	if err != nil {
		return err
	}
	defer f.Close()
	return screenshot.EncodeBufferPNG(f, result.Buffer, result.Format, nil)
}

// writeFramePNG writes a freeze frame with owner-only permissions and
// refuses to follow a symlink at the destination. writePNG stays the
// writer for user-chosen save destinations, where following a user's own
// symlink is expected.
func writeFramePNG(result *screenshot.CaptureResult, path string) error {
	fd, err := unix.Open(path, unix.O_WRONLY|unix.O_CREAT|unix.O_TRUNC|unix.O_NOFOLLOW, 0o600)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), path)
	defer f.Close()
	return screenshot.EncodeBufferPNG(f, result.Buffer, result.Format, nil)
}

func (s *Service) saveCapture(result *screenshot.CaptureResult, filename string) (string, int, int, error) {
	dir := screenshotsDir(s.paths)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", 0, 0, err
	}
	if filename == "" {
		filename = "Screenshot_" + time.Now().Format("2006-01-02-15-04-05") + ".png"
	}
	outPath := filepath.Join(dir, filename)
	if err := writePNG(result, outPath); err != nil {
		return "", 0, 0, err
	}
	return outPath, result.Buffer.Width, result.Buffer.Height, nil
}

func screenshotsDir(p *paths.Paths) string {
	return filepath.Join(p.PicturesDir(), "Screenshots")
}
