package clipboard

import (
	"reflect"
	"testing"
)

func TestOfferMimes(t *testing.T) {
	wantText := []string{"text/plain;charset=utf-8", "text/plain", "UTF8_STRING"}
	for _, in := range []string{"text/plain;charset=utf-8", "text/plain"} {
		if got := offerMimes(in); !reflect.DeepEqual(got, wantText) {
			t.Fatalf("offerMimes(%q) = %v, want %v", in, got, wantText)
		}
	}
	for _, in := range []string{"image/png", "text/uri-list", "text/html"} {
		want := []string{in}
		if got := offerMimes(in); !reflect.DeepEqual(got, want) {
			t.Fatalf("offerMimes(%q) = %v, want %v", in, got, want)
		}
	}
}
