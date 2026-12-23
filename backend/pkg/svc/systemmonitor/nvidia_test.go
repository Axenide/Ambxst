package systemmonitor

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSampleNvidia(t *testing.T) {
	// run samples every 2 s for the given time and returns the nvidia-smi count
	run := func(t *testing.T, status, control string, usage float64, d time.Duration) int {
		t.Helper()
		dir := t.TempDir()
		for name, v := range map[string]string{"runtime_status": status, "control": control} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(v+"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		m, calls := &Monitor{}, 0
		g := GPUInfo{Vendor: "nvidia", PCIID: "gpu", PowerPath: filepath.Join(dir, "runtime_status")}
		start := time.Unix(1000, 0)
		for e := time.Duration(0); e < d; e += 2 * time.Second {
			m.sampleNvidia(g, start.Add(e), func(string) (float64, int) { calls++; return usage, 40 })
		}
		return calls
	}

	for _, tc := range []struct {
		name, status, control string
		usage                 float64
		want                  int
	}{
		{"suspended is never queried", "suspended", "auto", 0, 0},
		{"idle backs off", "active", "auto", 0, 4}, // 0, 2, 4, then 34 s
		{"busy keeps full rate", "active", "auto", 50, 30},
		{"no runtime PM keeps full rate", "active", "on", 0, 30},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := run(t, tc.status, tc.control, tc.usage, time.Minute); got != tc.want {
				t.Errorf("nvidia-smi calls in 60 s = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestSampleNvidiaResumesWhenBusy(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "runtime_status")
	os.WriteFile(p, []byte("active"), 0o600)
	os.WriteFile(filepath.Join(dir, "control"), []byte("auto"), 0o600)
	m, calls, usage := &Monitor{}, 0, 0.0
	q := func(string) (float64, int) { calls++; return usage, 40 }
	g := GPUInfo{PCIID: "gpu", PowerPath: p}
	now := time.Unix(1000, 0)
	for range 3 {
		m.sampleNvidia(g, now, q)
	}
	usage = 80
	if u, _ := m.sampleNvidia(g, now.Add(2*time.Second), q); u != 0 || calls != 3 {
		t.Fatalf("expected cached idle reading, got %v after %d calls", u, calls)
	}
	for i := range 3 {
		if u, _ := m.sampleNvidia(g, now.Add(nvidiaIdleInterval+time.Duration(i)*2*time.Second), q); u != 80 {
			t.Fatalf("usage = %v, want 80", u)
		}
	}
	if calls != 6 {
		t.Fatalf("calls = %d, want 6", calls)
	}
}
