"""A person's calendar shared with other people (hub_calendar.py), and who is refused what."""

import json

import files_server as fs
from test_files_server import H, client, sign_in  # noqa: F401 - the fixture
from test_hub_calendar_chat import store  # noqa: F401 - the fixture
from test_hub_caldav import BEN, PHONE_EVENT, dav, ok  # noqa: F401 - the fixture

SHARED = "from:anna:main"


def add(c, place, kind="event", **item):
    if kind == "event":
        item = {"title": "Dentist", "start": "2026-10-05T09:00", "end": "2026-10-05T10:00", **item}
    return c.post("/api/calendar/item", json={"place": place, "kind": kind, "item": item}, headers=H)


def share(c, to, calendar="main"):
    sign_in(c, "anna", "anna-pass")
    return c.post("/api/calendar/sharing", json={"calendar": calendar, "to": to}, headers=H)


def places(c, user="ben"):
    sign_in(c, user, f"{user}-pass")
    return {p["id"]: p for p in c.get("/api/calendar").get_json()["places"]}


def test_only_the_shared_calendar_is_seen_and_reading_is_all_of_it(store):  # noqa: F811
    sign_in(store, "anna", "anna-pass")
    add(store, "own", title="Seen")
    work = add(store, "own", "calendar", name="Secret", color="#616161").get_json()["item"]
    hidden = add(store, "own", title="Hidden", calendar=work["id"]).get_json()["item"]
    add(store, "own", "task", title="Private task")
    assert SHARED not in places(store)
    made = share(store, {"ben": "read"})
    assert made.status_code == 200 and made.get_json() == {"people": ["ben"], "to": {"ben": "read"}}
    got = places(store)[SHARED]
    assert got["from"] == "anna" and got["writable"] is False and got["tasks"] == []
    assert [c["id"] for c in got["calendars"]] == ["main"]
    assert [e["title"] for e in got["events"]] == ["Seen"]
    assert hidden["id"] not in json.dumps(got) and "Private task" not in json.dumps(got)
    seen = got["events"][0]
    assert add(store, SHARED, title="Mine now", id=seen["id"]).status_code == 403
    assert add(store, SHARED).status_code == 403
    assert store.post("/api/calendar/delete", json={"place": SHARED, "kind": "event", "id": seen["id"]},
                      headers=H).status_code == 403
    assert add(store, "own", title="x").status_code == 404        # ben has no calendar of his own here


def test_changing_is_as_the_owner_and_stays_in_that_calendar(store):  # noqa: F811
    sign_in(store, "anna", "anna-pass")
    other = add(store, "own", "calendar", name="Secret", color="#616161").get_json()["item"]
    hidden = add(store, "own", title="Hidden", calendar=other["id"]).get_json()["item"]
    share(store, {"ben": "write"})
    sign_in(store, "ben", "ben-pass")
    store.data_calls.clear()
    made = add(store, SHARED, title="From Ben", calendar=other["id"])       # the calendar is not his to choose
    assert made.status_code == 200 and made.get_json()["item"]["calendar"] == "main"
    assert [c["id"] for c in made.get_json()["calendars"]] == ["main"]
    assert all(user == "anna" for _, user in store.data_calls)
    assert add(store, SHARED, title="Taken over", id=hidden["id"]).status_code == 400
    for kind, item in (("task", {"title": "t"}), ("calendar", {"name": "n", "color": "#616161", "id": "main"})):
        assert add(store, SHARED, kind, **item).status_code == 400
    assert store.post("/api/calendar/delete", json={"place": SHARED, "kind": "event", "id": hidden["id"]},
                      headers=H).status_code == 400
    assert store.post("/api/calendar/delete", json={"place": SHARED, "kind": "calendar", "id": "main"},
                      headers=H).status_code == 400
    mine = places(store, "anna")["own"]
    assert sorted(e["title"] for e in mine["events"]) == ["From Ben", "Hidden"]
    assert [c["name"] for c in mine["calendars"]] == ["anna", "Secret"]


def test_who_may_share_and_with_whom(store):  # noqa: F811
    assert share(store, {"nobody": "read"}).status_code == 400
    assert share(store, {"old": "read"}).status_code == 400       # cannot sign in
    assert share(store, {"anna": "read"}).status_code == 400
    assert share(store, {"ben": "admin"}).status_code == 400
    assert share(store, {"ben": "read"}, calendar="nope").status_code == 403
    share(store, {"ben": "write"})
    sign_in(store, "ben", "ben-pass")
    # What was shared with him is not his to share or to look up.
    assert store.post("/api/calendar/sharing", json={"calendar": "main", "to": {"anna": "read"}},
                      headers=H).status_code == 403
    assert store.get("/api/calendar/sharing?calendar=main").status_code == 403
    sign_in(store, "admin", "admin-pass")
    assert store.post("/api/calendar/sharing", json={"calendar": "main", "to": {}}, headers=H).status_code == 403


def test_both_sides_can_end_it(store):  # noqa: F811
    share(store, {"ben": "write"})
    share(store, {})
    assert SHARED not in places(store)
    assert add(store, SHARED).status_code == 404
    share(store, {"ben": "read"})
    sign_in(store, "ben", "ben-pass")
    assert store.post("/api/calendar/leave", json={"place": SHARED}, headers=H).status_code == 200
    assert store.post("/api/calendar/leave", json={"place": SHARED}, headers=H).status_code == 404
    assert SHARED not in places(store)


def test_a_new_person_with_an_old_name_and_a_deleted_calendar_inherit_nothing(store):  # noqa: F811
    sign_in(store, "anna", "anna-pass")
    cal = add(store, "own", "calendar", name="Trip", color="#616161").get_json()["item"]
    share(store, {"ben": "read"}, calendar=cal["id"])
    share(store, {"ben": "read"})
    users = json.loads(open(fs.USERS_FILE).read())
    users["ben"]["created_at"] = "later"
    open(fs.USERS_FILE, "w").write(json.dumps(users))
    assert not [p for p in places(store) if p.startswith("from:")]
    sign_in(store, "anna", "anna-pass")
    store.post("/api/calendar/delete", json={"place": "own", "kind": "calendar", "id": cal["id"]}, headers=H)
    import hub_calendar
    assert [x["calendar"] for x in hub_calendar._load_shares()] == ["main"]


def test_phones_keep_to_the_same_rights(dav):  # noqa: F811
    share(dav, {"ben": "read"})
    name = "/dav/ben/from-anna.main/"
    home = ok(dav.open("/dav/ben/", method="PROPFIND", headers={**BEN, "Depth": "1"}))
    assert name in home and "from-anna~tasks" not in home
    put = dav.open(name + "a.ics", method="PUT", headers={**BEN, "Content-Type": "text/calendar"}, data=PHONE_EVENT)
    assert put.status_code == 403
    share(dav, {"ben": "write"})
    put = dav.open(name + "a.ics", method="PUT", headers={**BEN, "Content-Type": "text/calendar"}, data=PHONE_EVENT)
    assert put.status_code == 201, put.get_data(as_text=True)
    assert [e["title"] for e in places(dav, "anna")["own"]["events"]] == ["Choir, with Ben"]
    # The name and colour stay the owner's.
    body = ('<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:" xmlns:A="http://apple.com/ns/ical/">'
            '<D:set><D:prop><D:displayname>Mine</D:displayname><A:calendar-color>#d50000</A:calendar-color>'
            '</D:prop></D:set></D:propertyupdate>')
    dav.open(name, method="PROPPATCH", headers=BEN, data=body)
    assert places(dav, "anna")["own"]["calendars"][0]["color"] == "#039be5"
    assert dav.open(name + "a.ics", method="DELETE", headers=BEN).status_code == 204
    share(dav, {})
    assert dav.open(name, method="PROPFIND", headers={**BEN, "Depth": "1"}).status_code == 404
