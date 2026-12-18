const mongoose = require("mongoose");
const { Schema } = mongoose;
const { ObjectId } = Schema;

// const stopSchema = new Schema();
const objectIdToTimestamp = require("objectid-to-timestamp");

const RouteStopSchema = new Schema(
  {
    routeId: { type: ObjectId, ref: "Route", required: true },
    stopId: { type: ObjectId, ref: "Location", required: true },
    order: { type: Number, default: 1 },
    minimum_fare_pickup: { type: Number, default: 0, index: true },
    minimum_fare_drop: { type: Number, default: 0, index: true },
    price_per_km_drop: { type: Number, default: 0, index: true },
    price_per_km_pickup: { type: Number, default: 0, index: true },
    distance: { type: Number, default: 0 },
  },
  { timestamps: true },
);

RouteStopSchema.statics = {
  async stopOrderValidate(pickupId, dropId) {
    // True when some route has a pickup stop that comes before a drop stop
    // (by the stop's configured `order`, not by insertion order).
    const toIds = (ids) =>
      (ids || [])
        .filter((id) => mongoose.isValidObjectId(String(id)))
        .map((id) => String(id));
    const pickups = new Set(toIds(pickupId));
    const drops = new Set(toIds(dropId));
    if (!pickups.size || !drops.size) return [{ result: false }];

    const rows = await this.find(
      { stopId: { $in: [...pickups, ...drops] } },
      "routeId stopId order",
    ).lean();
    const byRoute = {};
    rows.forEach((row) => {
      (byRoute[String(row.routeId)] = byRoute[String(row.routeId)] || []).push(row);
    });
    const result = Object.values(byRoute).some((stops) =>
      stops.some(
        (a) =>
          pickups.has(String(a.stopId)) &&
          stops.some((b) => drops.has(String(b.stopId)) && b.order > a.order),
      ),
    );
    return [{ result }];
  },
  validateAndConvert(inputString) {
    if (Array.isArray(inputString)) {
      return inputString.map((item) => String(item).trim());
    }
    if (inputString === undefined || inputString === null) {
      return [];
    }
    inputString = String(inputString);
    // Remove any leading or trailing spaces
    inputString = inputString.trim();

    // Check if the inputString contains a comma
    if (inputString.includes(",")) {
      // Split the string into an array using comma as the separator
      return inputString.split(",").map((item) => item.trim());
    } else {
      // If there's no comma, convert the single item to an array
      return [inputString];
    }
  },
  formatstops(data, pickupId, dropId) {
    const selectableItems = [];
    data.forEach((item) => {
      selectableItems.push({
        id: item.id,
        name: item.location.title,
        pickup: objectIdToTimestamp(item.id) == pickupId ? true : false,
        drop: objectIdToTimestamp(item.id) == dropId ? true : false,
        lat: item.location.coordinates[1],
        lng: item.location.coordinates[0],
      });
    });
    return selectableItems;
  },
};

module.exports = mongoose.model("Route_Stop", RouteStopSchema);
