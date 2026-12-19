package compositor

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"testing"
	"time"

	"ambxst/backend/pkg/ipc"
)

func TestAxctlMediaSubscription(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "upstream.sock")
	t.Setenv("AXCTL_SOCKET", socket)
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	mgr := NewManager(nil)
	mgr.started = true
	svc := Service{mgr: mgr}
	early := &ipc.Subscriber{Events: make(chan ipc.ServiceEvent, 16)}
	svc.subscribeAxctl(early)
	stateUpdates, cancel := mgr.Subscribe()
	defer cancel()
	<-stateUpdates
	mgr.wg.Add(1)
	go mgr.subscribeLoop()
	defer mgr.Close()

	connect := func() *net.UnixConn {
		t.Helper()
		if err := ln.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
			t.Fatal(err)
		}
		conn, err := ln.AcceptUnix()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		if err := conn.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
			t.Fatal(err)
		}
		var req struct{ Method string }
		if err := json.NewDecoder(conn).Decode(&req); err != nil || req.Method != "System.Subscribe" {
			t.Fatalf("subscribe request method %q, err %v", req.Method, err)
		}
		return conn
	}
	send := func(conn net.Conn, message string) {
		t.Helper()
		if _, err := io.WriteString(conn, message+"\n"); err != nil {
			t.Fatal(err)
		}
	}
	expect := func(sub *ipc.Subscriber, name, params string) {
		t.Helper()
		select {
		case event := <-sub.Events:
			data, err := json.Marshal(event.Data)
			if err != nil || event.Service != name || string(data) != params {
				t.Fatalf("got %s %s (marshal error %v), want %s %s", event.Service, data, err, name, params)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("timed out waiting for %s", name)
		}
	}

	conn := connect()
	defer conn.Close()
	send(conn, `{"id":1,"result":"subscribed"}`)
	select {
	case event := <-early.Events:
		t.Fatalf("unexpected event before State.Dump: %+v", event)
	default:
	}
	const dump = `{"method":"State.Dump","state":{}}`
	send(conn, dump)
	expect(early, "media.ready", "null")

	late := &ipc.Subscriber{Events: make(chan ipc.ServiceEvent, 16)}
	svc.subscribeAxctl(late)
	events := []struct{ method, service, params string }{
		{"Event.MediaPlayerAdded", "media.added", `{"player":"music.instance"}`},
		{"Event.MediaPlayerChanged", "media.changed", `{"player":"music.instance","changed":{"Metadata":{"mpris:length":9007199254740993}},"invalidated":["Volume"]}`},
		{"Event.MediaSeeked", "media.seeked", `{"player":"music.instance","position":1.25}`},
		{"Event.MediaPlayerRemoved", "media.removed", `{"player":"music.instance"}`},
	}
	for _, event := range events {
		send(conn, fmt.Sprintf(`{"method":%q,"params":%s}`, event.method, event.params))
	}
	expect(late, "media.ready", "null")
	for _, expected := range events {
		expect(early, expected.service, expected.params)
		expect(late, expected.service, expected.params)
	}

	conn.Close()
	expect(early, "media.unavailable", "null")
	expect(late, "media.unavailable", "null")
	reconnected := connect()
	defer reconnected.Close()
	send(reconnected, `{"id":1,"result":"subscribed"}`)
	send(reconnected, dump)
	send(reconnected, `{"method":"Event.MediaPlayerAdded","params":{"player":"after.restart"}}`)
	expect(early, "media.ready", "null")
	expect(early, "media.added", `{"player":"after.restart"}`)
	expect(late, "media.ready", "null")
	expect(late, "media.added", `{"player":"after.restart"}`)
	for len(stateUpdates) > 0 {
		if update := <-stateUpdates; update.Method == mediaReady || update.Method == mediaUnavailable {
			t.Fatalf("unexpected lifecycle update in regular subscription: %+v", update)
		}
	}
}
