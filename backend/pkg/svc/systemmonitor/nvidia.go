package systemmonitor

import (
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	// idle samples in a row before nvidia-smi queries are spaced out
	nvidiaIdleSamples = 3
	// Every nvidia-smi run restarts the driver's idle countdown (about 10 s), so
	// polling faster than that keeps an unused GPU from ever suspending.
	nvidiaIdleInterval = 30 * time.Second
)

// nvidiaState is the last nvidia-smi reading for one GPU.
type nvidiaState struct {
	usage     float64
	temp      int
	idle      int
	lastQuery time.Time
}

// sampleNvidia reads a GPU without waking it when it is suspended, and without
// keeping it awake when it is idle.
func (m *Monitor) sampleNvidia(g GPUInfo, now time.Time, query func(string) (float64, int)) (float64, int) {
	m.nvidiaMu.Lock()
	defer m.nvidiaMu.Unlock()

	if g.PowerPath != "" {
		data, err := os.ReadFile(g.PowerPath)
		if err == nil && strings.TrimSpace(string(data)) != "active" {
			delete(m.nvidia, g.PCIID)
			return 0, -1
		}
	}

	st, ok := m.nvidia[g.PCIID]
	if !ok {
		st = &nvidiaState{}
		if m.nvidia == nil {
			m.nvidia = map[string]*nvidiaState{}
		}
		m.nvidia[g.PCIID] = st
	}

	if st.idle >= nvidiaIdleSamples && now.Sub(st.lastQuery) < nvidiaIdleInterval && canRuntimeSuspend(g) {
		return st.usage, st.temp
	}

	st.usage, st.temp = query(g.PCIID)
	st.lastQuery = now
	if st.usage > 0 {
		st.idle = 0
	} else {
		st.idle++
	}
	return st.usage, st.temp
}

// canRuntimeSuspend reports whether the kernel may power the GPU down when idle.
func canRuntimeSuspend(g GPUInfo) bool {
	if g.PowerPath == "" {
		return false
	}
	data, err := os.ReadFile(filepath.Join(filepath.Dir(g.PowerPath), "control"))
	return err == nil && strings.TrimSpace(string(data)) == "auto"
}
