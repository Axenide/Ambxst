package axmon

import (
	"encoding/json"
	"fmt"
	"os/exec"
)

type Monitor struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	// Explicit logical extents from axctl. Older axctl versions omit
	// them (and report width/height in different units per compositor),
	// in which case the accessors fall back to the legacy behavior.
	LogicalW  int                    `json:"logical_width"`
	LogicalH  int                    `json:"logical_height"`
	Scale     float64                `json:"scale"`
	IsFocused bool                   `json:"is_focused"`
	// PosX/PosY are the typed top-level position fields; axctl omits
	// them when the value is 0 or unknown, so 0 covers both cases.
	PosX     int                    `json:"x,omitempty"`
	PosY     int                    `json:"y,omitempty"`
	Metadata map[string]interface{} `json:"metadata,omitempty"`
}

func (m Monitor) X() int {
	return m.PosX
}

func (m Monitor) Y() int {
	return m.PosY
}

func (m Monitor) Transform() int {
	if v, ok := m.Metadata["transform"].(float64); ok {
		return int(v)
	}
	return 0
}

func (m Monitor) EffectiveScale() float64 {
	if m.Scale > 0 {
		return m.Scale
	}
	return 1.0
}

// LogicalWidth returns the width in logical pixels when axctl reports it
// explicitly, falling back to the legacy raw width.
func (m Monitor) LogicalWidth() int {
	if m.LogicalW > 0 {
		return m.LogicalW
	}
	return m.Width
}

// LogicalHeight returns the height in logical pixels when axctl reports
// it explicitly, falling back to the legacy raw height.
func (m Monitor) LogicalHeight() int {
	if m.LogicalH > 0 {
		return m.LogicalH
	}
	return m.Height
}

// List returns the current monitor layout via axctl.
func List() ([]Monitor, error) {
	out, err := exec.Command("axctl", "monitor", "list").Output()
	if err != nil {
		return nil, fmt.Errorf("axctl monitor list: %w", err)
	}
	var monitors []Monitor
	if err := json.Unmarshal(out, &monitors); err != nil {
		return nil, fmt.Errorf("parse monitors: %w", err)
	}
	return monitors, nil
}

// FindByName returns the monitor with the given output name.
func FindByName(monitors []Monitor, name string) (*Monitor, bool) {
	for i := range monitors {
		if monitors[i].Name == name {
			return &monitors[i], true
		}
	}
	return nil, false
}

// Focused returns the focused monitor, or the first one.
func Focused(monitors []Monitor) (*Monitor, bool) {
	for i := range monitors {
		if monitors[i].IsFocused {
			return &monitors[i], true
		}
	}
	if len(monitors) > 0 {
		return &monitors[0], true
	}
	return nil, false
}

// Containing resolves which monitor holds a logical global point.
// Extents use logical dimensions: raw width/height are in compositor
// units that don't necessarily match the logical x/y positions, so
// comparing against the raw size overextends scaled outputs into their
// neighbor.
func Containing(monitors []Monitor, x, y int) (*Monitor, bool) {
	for i := range monitors {
		m := &monitors[i]
		mx, my := m.X(), m.Y()
		if x >= mx && x < mx+m.LogicalWidth() && y >= my && y < my+m.LogicalHeight() {
			return m, true
		}
	}
	return nil, false
}
