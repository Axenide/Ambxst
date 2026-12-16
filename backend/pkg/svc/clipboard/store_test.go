package clipboard

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ambxst/backend/pkg/paths"
)

func testPaths(t *testing.T) *paths.Paths {
	t.Helper()
	base := t.TempDir()
	// Isolate the runtime dir: ClipboardTmpDB and the image cache live in
	// XDG_RUNTIME_DIR and must never touch the user's live session files.
	t.Setenv("XDG_RUNTIME_DIR", base)
	p := &paths.Paths{
		ConfigDir: filepath.Join(base, "config"),
		DataDir:   filepath.Join(base, "data"),
		StateDir:  filepath.Join(base, "state"),
		CacheDir:  filepath.Join(base, "cache"),
	}
	if err := os.MkdirAll(filepath.Join(p.ConfigDir, "config"), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{p.DataDir, p.StateDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	return p
}

// seedLegacyDB creates a plaintext legacy clipboard.db with two text items
// (one pinned), one image item referencing a file, using the old schema.
func seedLegacyDB(t *testing.T, p *paths.Paths) {
	t.Helper()
	legacy, err := sql.Open("sqlite3", "file:"+p.ClipboardDB())
	if err != nil {
		t.Fatal(err)
	}
	defer legacy.Close()
	ddl := `
CREATE TABLE clipboard_items (
	id INTEGER PRIMARY KEY,
	content_hash TEXT NOT NULL UNIQUE,
	mime_type TEXT NOT NULL,
	preview BLOB,
	full_content BLOB,
	is_image INTEGER DEFAULT 0,
	binary_path TEXT,
	size INTEGER DEFAULT 0,
	pinned INTEGER DEFAULT 0,
	display_index INTEGER DEFAULT 0,
	alias TEXT,
	created_at INTEGER,
	updated_at INTEGER
);`
	if _, err := legacy.Exec(ddl); err != nil {
		t.Fatal(err)
	}
	imgPath := filepath.Join(p.DataDir, "clipboard-data", "img.png")
	if err := os.MkdirAll(filepath.Dir(imgPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(imgPath, []byte("PNGDATA"), 0o600); err != nil {
		t.Fatal(err)
	}
	stmts := []string{
		`INSERT INTO clipboard_items (content_hash, mime_type, preview, full_content, is_image, binary_path, size, pinned, display_index, created_at, updated_at) VALUES ('h1', 'text/plain', 'hello', 'hello', 0, '', 5, 1, 0, 1, 1);`,
		`INSERT INTO clipboard_items (content_hash, mime_type, preview, full_content, is_image, binary_path, size, pinned, display_index, created_at, updated_at) VALUES ('h2', 'image/png', '[Image]', NULL, 1, '` + imgPath + `', 7, 1, 1, 2, 2);`,
		`INSERT INTO clipboard_items (content_hash, mime_type, preview, full_content, is_image, binary_path, size, pinned, display_index, created_at, updated_at) VALUES ('h3', 'text/plain', 'world', 'world', 0, '', 5, 0, 0, 3, 3);`,
	}
	for _, q := range stmts {
		if _, err := legacy.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
}

func TestMigrationAndRetention(t *testing.T) {
	p := testPaths(t)
	seedLegacyDB(t, p)

	st, err := newStore(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.close()

	// Legacy artifacts removed; only pinned items migrated.
	if _, err := os.Stat(p.ClipboardDB()); !os.IsNotExist(err) {
		t.Fatal("legacy db not removed")
	}
	if _, err := os.Stat(p.ClipboardDataDir()); !os.IsNotExist(err) {
		t.Fatal("legacy data dir not removed")
	}

	items := st.listItems()
	if len(items) != 2 {
		t.Fatalf("expected 2 items (pinned only), got %d", len(items))
	}
	// Pinned first; image content folded in as blob.
	if items[0]["id"] != "p:1" {
		t.Fatalf("expected pinned item first, got %v", items[0]["id"])
	}
	blob, _, err := st.imageBlob(itemID{pinned: true, id: 2})
	if err != nil || string(blob) != "PNGDATA" {
		t.Fatalf("pinned image blob not migrated: %v %q", err, blob)
	}

	// Retention: cap unpinned history at maxUnpinnedItems.
	for i := 0; i < 60; i++ {
		content := []byte("item-" + strings.Repeat("x", i))
		if ok, err := st.insertUnpinned("text/plain", nil, content, false, int64(len(content))); err != nil || !ok {
			t.Fatalf("insert %d: ok=%v err=%v", i, ok, err)
		}
	}
	items = st.listItems()
	unpinnedCount := 0
	for _, it := range items {
		if it["id"].(string)[0] == 'u' {
			unpinnedCount++
		}
	}
	if unpinnedCount != maxUnpinnedItems {
		t.Fatalf("expected %d unpinned, got %d", maxUnpinnedItems, unpinnedCount)
	}
}

func TestTogglePinAndTmpMode(t *testing.T) {
	p := testPaths(t)
	st, err := newStore(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.close()

	if ok, _ := st.insertUnpinned("text/plain", nil, []byte("item1"), false, 5); !ok {
		t.Fatal("insert failed")
	}
	items := st.listItems()
	if len(items) != 1 || items[0]["id"] != "u:1" {
		t.Fatalf("unexpected list: %v", items)
	}

	// Pin it: crosses to the pinned store.
	if err := st.togglePin(itemID{id: 1}); err != nil {
		t.Fatal(err)
	}
	items = st.listItems()
	if len(items) != 1 || items[0]["id"] != "p:1" || items[0]["pinned"] != 1 {
		t.Fatalf("pin failed: %v", items)
	}

	// Copying the same content again must NOT duplicate it across stores
	// (cross-store dedup keeps pinned items pinned).
	if ok, _ := st.insertUnpinned("text/plain", nil, []byte("item1"), false, 5); ok {
		t.Fatal("pinned content was duplicated into the unpinned store")
	}
	if err := st.togglePin(itemID{pinned: true, id: 1}); err != nil {
		t.Fatal(err)
	}
	items = st.listItems()
	if len(items) != 1 || items[0]["id"].(string)[0] != 'u' {
		t.Fatalf("unpin dedup failed: %v", items)
	}

	// Re-pin it so the tmpfs assertions below have a pinned survivor.
	rePinned, _ := parseID(items[0]["id"].(string))
	if err := st.togglePin(rePinned); err != nil {
		t.Fatal(err)
	}

	// tmpfs mode moves unpinned history to the runtime dir.
	if ok, _ := st.insertUnpinned("text/plain", nil, []byte("item2"), false, 5); !ok {
		t.Fatal("insert failed")
	}
	if err := st.setTmpMode(true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p.ClipboardTmpDB()); err != nil {
		t.Fatalf("tmp db missing: %v", err)
	}
	items = st.listItems()
	if len(items) != 2 {
		t.Fatalf("expected 2 items after tmp switch, got %d", len(items))
	}

	// Deactivating discards the tmp store; pinned survives.
	if err := st.setTmpMode(false); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p.ClipboardTmpDB()); !os.IsNotExist(err) {
		t.Fatal("tmp db not removed on deactivate")
	}
	items = st.listItems()
	if len(items) != 1 || items[0]["id"].(string)[0] != 'p' {
		t.Fatalf("expected only pinned after deactivate, got %v", items)
	}
}

// TestRowIDsAreNotReused: deleting the newest row must not hand its id to
// the next insert — QML-side caches key off (id, hash) but stale ids would
// otherwise alias previews across items.
func TestRowIDsAreNotReused(t *testing.T) {
	p := testPaths(t)
	st, err := newStore(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.close()

	if ok, _ := st.insertUnpinned("text/plain", nil, []byte("first"), false, 5); !ok {
		t.Fatal("insert failed")
	}
	items := st.listItems()
	firstID := items[0]["id"].(string)
	id, _ := parseID(firstID)
	if _, err := st.deleteItem(id); err != nil {
		t.Fatal(err)
	}
	if ok, _ := st.insertUnpinned("text/plain", nil, []byte("second"), false, 6); !ok {
		t.Fatal("insert failed")
	}
	items = st.listItems()
	if len(items) != 1 {
		t.Fatalf("expected 1 item, got %d", len(items))
	}
	if items[0]["id"].(string) == firstID {
		t.Fatalf("rowid %s was reused after delete", firstID)
	}
}

// TestMimesRoundtrip: offered mime lists persist and come back in list.
func TestMimesRoundtrip(t *testing.T) {
	p := testPaths(t)
	st, err := newStore(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.close()

	mimes := []string{"text/plain;charset=utf-8", "text/plain", "text/html"}
	if ok, _ := st.insertUnpinned("text/plain;charset=utf-8", mimes, []byte("hello"), false, 5); !ok {
		t.Fatal("insert failed")
	}
	items := st.listItems()
	got, ok := items[0]["mimes"].([]string)
	if !ok || len(got) != 3 || got[0] != "text/plain;charset=utf-8" {
		t.Fatalf("mimes roundtrip failed: %v", items[0]["mimes"])
	}

	// Re-insert (bump) refreshes the mime list.
	if ok, _ := st.insertUnpinned("text/plain;charset=utf-8", []string{"text/plain"}, []byte("hello"), false, 5); !ok {
		t.Fatal("bump failed")
	}
	items = st.listItems()
	got, ok = items[0]["mimes"].([]string)
	if !ok || len(got) != 1 {
		t.Fatalf("mimes not refreshed on bump: %v", items[0]["mimes"])
	}
}

func TestFTSSkipsImagesAndStaysConsistent(t *testing.T) {
	p := testPaths(t)
	st, err := newStore(p)
	if err != nil {
		t.Fatal(err)
	}
	defer st.close()

	if ok, err := st.insertUnpinned("text/plain", nil, []byte("needle text entry"), false, 17); err != nil || !ok {
		t.Fatalf("insert text: ok=%v err=%v", ok, err)
	}
	imgBytes := []byte("PNGFAKEIMAGE_uniquetoken_payload")
	if ok, err := st.insertUnpinned("image/png", nil, imgBytes, true, int64(len(imgBytes))); err != nil || !ok {
		t.Fatalf("insert image: ok=%v err=%v", ok, err)
	}

	// Bump and reorder trigger compactTx; FTS5 should stay intact and never index the image.
	if ok, err := st.insertUnpinned("text/plain", nil, []byte("needle text entry"), false, 17); err != nil || !ok {
		t.Fatalf("bump text: ok=%v err=%v", ok, err)
	}

	var count int
	if err := st.unpinned.QueryRow(`SELECT COUNT(*) FROM clipboard_fts WHERE clipboard_fts MATCH 'needle';`).Scan(&count); err != nil {
		t.Fatalf("fts text query: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected 1 text match in fts, got %d", count)
	}
	if err := st.unpinned.QueryRow(`SELECT COUNT(*) FROM clipboard_fts WHERE clipboard_fts MATCH 'uniquetoken';`).Scan(&count); err != nil {
		t.Fatalf("fts image query: %v", err)
	}
	if count != 0 {
		t.Fatalf("image blob was indexed into fts (%d matches)", count)
	}

	// Delete both rows and verify FTS5 integrity.
	for _, it := range st.listItems() {
		id, _ := parseID(it["id"].(string))
		if _, err := st.deleteItem(id); err != nil {
			t.Fatalf("delete %v: %v", id, err)
		}
	}
	if _, err := st.unpinned.Exec(`INSERT INTO clipboard_fts(clipboard_fts) VALUES('integrity-check');`); err != nil {
		t.Fatalf("fts integrity-check after deletes: %v", err)
	}
}

func TestMigrateTriggersDropsImageEntriesFromFTS(t *testing.T) {
	p := testPaths(t)
	st, err := newStore(p)
	if err != nil {
		t.Fatal(err)
	}

	// Simulate an existing database with the old unfiltered triggers.
	legacyTriggers := `
DROP TRIGGER IF EXISTS clipboard_items_ai;
DROP TRIGGER IF EXISTS clipboard_items_ad;
DROP TRIGGER IF EXISTS clipboard_items_au_del;
DROP TRIGGER IF EXISTS clipboard_items_au_ins;
CREATE TRIGGER clipboard_items_ai AFTER INSERT ON clipboard_items BEGIN
	INSERT INTO clipboard_fts(rowid, preview, full_content) VALUES (new.id, new.preview, new.full_content);
END;
CREATE TRIGGER clipboard_items_ad AFTER DELETE ON clipboard_items BEGIN
	INSERT INTO clipboard_fts(clipboard_fts, rowid, preview, full_content) VALUES ('delete', old.id, old.preview, old.full_content);
END;
CREATE TRIGGER clipboard_items_au AFTER UPDATE ON clipboard_items BEGIN
	INSERT INTO clipboard_fts(clipboard_fts, rowid, preview, full_content) VALUES ('delete', old.id, old.preview, old.full_content);
	INSERT INTO clipboard_fts(rowid, preview, full_content) VALUES (new.id, new.preview, new.full_content);
END;`
	if _, err := st.unpinned.Exec(legacyTriggers); err != nil {
		t.Fatalf("seed legacy triggers: %v", err)
	}
	if ok, err := st.insertUnpinned("text/plain", nil, []byte("keepme text"), false, 11); err != nil || !ok {
		t.Fatalf("insert text: ok=%v err=%v", ok, err)
	}
	if ok, err := st.insertUnpinned("image/png", nil, []byte("blobtoken image"), true, 15); err != nil || !ok {
		t.Fatalf("insert image: ok=%v err=%v", ok, err)
	}
	st.close()

	// Reopening runs migrateTriggers and purges image rows from clipboard_fts.
	st2, err := newStore(p)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer st2.close()

	var legacyCount int
	if err := st2.unpinned.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name = 'clipboard_items_au';`).Scan(&legacyCount); err != nil {
		t.Fatal(err)
	}
	if legacyCount != 0 {
		t.Fatalf("legacy trigger clipboard_items_au still exists")
	}
	var imgMatches, textMatches int
	if err := st2.unpinned.QueryRow(`SELECT COUNT(*) FROM clipboard_fts WHERE clipboard_fts MATCH 'blobtoken';`).Scan(&imgMatches); err != nil {
		t.Fatal(err)
	}
	if imgMatches != 0 {
		t.Fatalf("migrated fts still contains image data (%d matches)", imgMatches)
	}
	if err := st2.unpinned.QueryRow(`SELECT COUNT(*) FROM clipboard_fts WHERE clipboard_fts MATCH 'keepme';`).Scan(&textMatches); err != nil {
		t.Fatal(err)
	}
	if textMatches != 1 {
		t.Fatalf("migrated fts lost text entry (got %d matches)", textMatches)
	}
	if _, err := st2.unpinned.Exec(`INSERT INTO clipboard_fts(clipboard_fts) VALUES('integrity-check');`); err != nil {
		t.Fatalf("fts integrity-check after migration: %v", err)
	}
}
