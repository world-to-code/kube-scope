package api

import (
	"net/http"
	"testing"
)

func TestCatalogObjectsCursor(t *testing.T) {
	_, h := newTestServer(&fakeReader{})
	type page struct {
		Items      []struct{ Name string }
		NextCursor *string
	}
	const url = "/api/v1/catalog/objects?resource=pods&limit=2"
	var first, second page
	if code := get(t, h, url, &first); code != http.StatusOK || len(first.Items) != 2 || first.NextCursor == nil {
		t.Fatalf("첫 쪽: %d %+v", code, first)
	}
	if code := get(t, h, url+"&cursor="+*first.NextCursor, &second); code != http.StatusOK || len(second.Items) != 1 || second.Items[0].Name != "c" || second.NextCursor != nil {
		t.Fatalf("둘째 쪽: %d %+v", code, second)
	}
	for _, bad := range []string{"/api/v1/catalog/objects", "/api/v1/catalog/objects?q=a", url + "&cursor=!!", url + "&cursor=e30"} {
		if code := get(t, h, bad, nil); code != http.StatusBadRequest {
			t.Errorf("%s: %d", bad, code)
		}
	}
	var kinds struct{ Items []any }
	if code := get(t, h, "/api/v1/catalog/kinds", &kinds); code != http.StatusOK || kinds.Items == nil {
		t.Errorf("종류: %d %+v", code, kinds)
	}
}
