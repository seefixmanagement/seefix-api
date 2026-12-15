# Campus location hierarchy

`Campuses → Buildings → BuildingFloors → FacilityLocations`. `FacilityLocations` remains the single catalog of rooms and areas. Its `CampusId` is required; `BuildingId` is optional for campus-wide locations and `BuildingFloorId` is optional for areas not on a building floor. Composite foreign keys prevent a location from pointing to another building's floor or campus.

Run `db/migrations/2026-12-15-campus-location-hierarchy.sql` in one transaction before deploying API code that reads the new columns. This is separate from the Automation-only updater. The migration only seeds room labels from the existing private UCLM model when installed, and links legacy reports only on an exact and unique building/floor/room match. It preserves original report text, IDs, GPS, statuses, and work-order links. Unverified, unlabeled and conflicting historical locations are not promoted to canonical locations.

Authenticated clients can read `/api/reference/campuses`, `/api/reference/building-floors?buildingId=…`, and `/api/reference/locations?buildingId=…&floorId=…`. Opt in to campus-level locations with `campusId`. Existing building-based clients retain the prior response fields; the API returns the canonical floor name when linked. Older submissions that don't have a location ID still work.

Do not retire the old `Floor` or report text fields until clients and automation no longer read them and unresolved historical records have been reviewed.
