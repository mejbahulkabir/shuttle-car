/**
 * Seeds a LOCAL development database with everything the user app needs for a
 * full booking: settings, payment gateway config, stops, a bus + seat layout,
 * two routes (morning + evening, both directions), daily schedules, an offer
 * and a pass.
 *
 *   npm run seed:dev            (from apps/api)
 *
 * Safe to re-run: documents are upserted by a stable key, not duplicated.
 * Refuses to run with NODE_ENV=production, and against a non-local MongoDB
 * unless SEED_ALLOW_REMOTE=true is set (e.g. to seed a fresh Atlas database):
 *
 *   SEED_ALLOW_REMOTE=true MONGO_URI="mongodb+srv://..." npm run seed:dev
 */
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const mongoose = require("mongoose");

const MONGO_URI = process.env.MONGO_URI || "";
if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed: NODE_ENV=production.");
  process.exit(1);
}
const isLocal = /mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(MONGO_URI);
if (!MONGO_URI || (!isLocal && process.env.SEED_ALLOW_REMOTE !== "true")) {
  console.error(
    "Refusing to seed: MONGO_URI is not a local database. Set SEED_ALLOW_REMOTE=true to seed it anyway.",
  );
  process.exit(1);
}
if (!isLocal) {
  console.log(`Seeding REMOTE database ${MONGO_URI.replace(/\/\/[^@]*@/, "//***@")}`);
}

const {
  Setting,
  PaymentGateway,
  Location,
  BusType,
  BusLayout,
  Bus,
  Route,
  RouteStop,
  BusSchedule,
  BusScheduleLocation,
  Offer,
  Pass,
} = require("../src/models");

const adminSettings = require("../../admin-api/src/api/seeders/settings.json");
const adminGateways = require("../../admin-api/src/api/seeders/payment_gateways.json");

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SEED_ADMIN_ID = new mongoose.Types.ObjectId("000000000000000000000a01");

// Bengaluru stops, in travel order for the outbound route. [lng, lat]
const STOPS = [
  { title: "Majestic Bus Stand", coords: [77.5713, 12.9767], address: "Kempegowda Bus Station, Gandhi Nagar, Bengaluru" },
  { title: "Corporation Circle", coords: [77.5866, 12.9655], address: "Corporation Circle, Sampangi Rama Nagar, Bengaluru" },
  { title: "Richmond Circle", coords: [77.5975, 12.9634], address: "Richmond Circle, Richmond Town, Bengaluru" },
  { title: "Koramangala Forum Mall", coords: [77.6113, 12.9346], address: "Forum Mall, Hosur Road, Koramangala, Bengaluru" },
  { title: "Silk Board Junction", coords: [77.6229, 12.9177], address: "Central Silk Board Junction, BTM Layout, Bengaluru" },
];
// km from the previous stop
const LEG_KM = [0, 2.1, 1.2, 3.6, 2.3];
// minutes between consecutive stops
const LEG_MIN = [0, 12, 8, 15, 10];

// Departure times (minutes after midnight) spread over the day so a search
// at almost any hour finds a bus at least 30 minutes away.
const OUTBOUND_DEPARTURES = [6 * 60, 7 * 60 + 30, 9 * 60, 11 * 60, 13 * 60, 15 * 60, 17 * 60, 19 * 60, 21 * 60];
const RETURN_DEPARTURES = [6 * 60 + 45, 8 * 60 + 15, 10 * 60, 12 * 60, 14 * 60, 16 * 60, 18 * 60, 20 * 60, 22 * 60];

async function upsert(Model, filter, doc) {
  return Model.findOneAndUpdate(filter, { $set: doc }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true });
}

function seatColumn(letter, count, ladiesUpTo, from = 1) {
  return Array.from({ length: count }, (_, i) => {
    const isLadies = i < ladiesUpTo;
    return { bus: 0, type: isLadies ? "sleeper-pink" : "sleeper", seat_no: `${letter}${from + i}`, is_ladies: isLadies };
  });
}

async function seedRoute({ title, stops, bus, departures }) {
  const route = await upsert(Route, { title }, { title, locationId: stops[0]._id, busId: bus._id, status: true });

  // Recreate route stops so their order always matches the list.
  await RouteStop.deleteMany({ routeId: route._id });
  for (let i = 0; i < stops.length; i++) {
    await RouteStop.create({
      routeId: route._id,
      stopId: stops[i]._id,
      order: i + 1,
      minimum_fare_pickup: 20,
      minimum_fare_drop: 20,
      price_per_km_pickup: 5,
      price_per_km_drop: 5,
      distance: stops[i].legKm,
    });
  }

  const start = new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1));
  const end = new Date(Date.UTC(new Date().getUTCFullYear() + 2, 11, 31));
  const travelMinutes = stops.reduce((sum, s) => sum + s.legMin, 0);

  const keep = [];
  for (const dep of departures) {
    const schedule = await upsert(
      BusSchedule,
      { routeId: route._id, departure_time: dep },
      { routeId: route._id, busId: bus._id, departure_time: dep, arrival_time: dep + travelMinutes, every: DAYS, start_date: start, end_date: end, status: true },
    );
    keep.push(schedule._id);
    await BusScheduleLocation.deleteMany({ busScheduleId: schedule._id });
    let t = dep;
    for (let i = 0; i < stops.length; i++) {
      t += stops[i].legMin;
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      await BusScheduleLocation.create({
        busScheduleId: schedule._id,
        stopId: stops[i]._id,
        arrival_time: t,
        departure_time: isFirst || isLast ? t : t + 1,
      });
      if (!isFirst && !isLast) t += 1; // 1 minute dwell
    }
  }
  // Drop schedules for this route that are no longer in the list.
  const stale = await BusSchedule.find({ routeId: route._id, _id: { $nin: keep } }, "_id").lean();
  if (stale.length) {
    await BusScheduleLocation.deleteMany({ busScheduleId: { $in: stale.map((s) => s._id) } });
    await BusSchedule.deleteMany({ _id: { $in: stale.map((s) => s._id) } });
  }
  return route;
}

async function main() {
  await mongoose.connect(MONGO_URI, { autoIndex: false });
  const db = mongoose.connection.db;

  // Indexes the code depends on but never creates (autoIndex is off).
  await db.collection("locations").createIndex({ location: "2dsphere" });
  await db.collection("bookings").createIndex({ pnr_no: 1 }, { unique: true });

  // Settings: admin defaults + local overrides (SMS off, no Firebase).
  // Fare = base fare + convenience fee (fee, fixed per booking or % of base via fee_type)
  //        + GST (tax %) on the convenience fee.
  const settings = JSON.parse(JSON.stringify(adminSettings));
  settings.general = { ...settings.general, name: "Share On Wheels", timezone: "Asia/Kolkata", tax: "18", fee: "10", fee_type: "fixed", default_currency: "₹", default_country: "IN" };
  settings.sms = { ...(settings.sms || {}), name: "demoMode" };
  settings.notifications = { otp_validation_via: false, firebase_key: "", firebase_database_url: "", firebase_credential: "", apple_key_id: "", apple_team_id: "", apple_key: "" };
  settings.refunds = { type: "percentage", amount: 25, contents: (settings.refunds && settings.refunds.contents) || "" };
  settings.app = { ...(settings.app || {}), max_distance: 3000, prebooking_time: 30 };
  const existingSetting = await Setting.findOne({}, "_id").lean();
  if (existingSetting) await Setting.updateOne({ _id: existingSetting._id }, { $set: settings });
  else await Setting.create(settings);

  // Payment gateways: Razorpay enabled with keys from .env, everything else disabled.
  const rzpKey = process.env.RAZORPAY_KEY_ID || "";
  const rzpSecret = process.env.RAZORPAY_KEY_SECRET || "";
  for (const gw of adminGateways) {
    let value = gw.value;
    if (gw.name === "is_enabled") value = gw.site === "Razorpay" ? "1" : "0";
    if (gw.site === "Razorpay" && gw.name === "key") value = rzpKey || "rzp_test_not_configured";
    if (gw.site === "Razorpay" && gw.name === "secret") value = rzpSecret || "not_configured";
    if (gw.site === "Razorpay" && gw.name === "currency") value = "INR";
    if (gw.site === "Razorpay" && gw.name === "mode") value = "sandbox";
    if (gw.site === "Razorpay" && gw.name === "webhook_secret" && process.env.RAZORPAY_WEBHOOK_SECRET) value = process.env.RAZORPAY_WEBHOOK_SECRET;
    await upsert(PaymentGateway, { site: gw.site, name: gw.name }, { site: gw.site, name: gw.name, value: value || "#" });
  }

  // Stops
  const stops = [];
  for (const s of STOPS) {
    stops.push(
      await upsert(Location, { title: s.title }, {
        title: s.title,
        type: "both",
        status: true,
        city: "Bengaluru",
        state: "Karnataka",
        files: [],
        location: { type: "Point", coordinates: s.coords, address: s.address, title: s.title },
      }),
    );
  }

  // Bus type, 10-seat layout (2 seats beside the driver + two 2x2 rows), bus
  const busType = await upsert(BusType, { name: "AC" }, { name: "AC", status: true });
  const columns = [seatColumn("A", 2, 2), seatColumn("B", 2, 2), [], seatColumn("C", 2, 2), seatColumn("D", 2, 2), []];
  const frontSeats = seatColumn("D", 2, 0, 3); // D3, D4
  const seatNumbers = [...columns.flat(), ...frontSeats].map((s) => s.seat_no).join(" , ");
  const layout = await upsert(BusLayout, { name: "2x2 - 10 seats" }, {
    name: "2x2 - 10 seats", max_seats: "10", layout: "layout-4", last_seat: "", status: true, seat_numbers: seatNumbers, combine_seats: columns, front_seats: frontSeats,
  });
  const bus = await upsert(Bus, { reg_no: "KA01AB1234" }, {
    adminId: SEED_ADMIN_ID, bustypeId: busType._id, buslayoutId: layout._id, code: "B001", name: "Shuttle 1",
    reg_no: "KA01AB1234", brand: "Tata", model_no: "Starbus AC", chassis_no: "", amenities: ["AC", "WiFi", "Charging point"], status: "Active",
  });

  // Outbound and return routes
  const withLegs = (list, legKm, legMin) => list.map((s, i) => Object.assign(s, { legKm: legKm[i], legMin: legMin[i] }));
  const outStops = withLegs(stops.map((s) => ({ _id: s._id })), LEG_KM, LEG_MIN);
  const retStops = withLegs(
    [...stops].reverse().map((s) => ({ _id: s._id })),
    [0, ...[...LEG_KM].slice(1).reverse()],
    [0, ...[...LEG_MIN].slice(1).reverse()],
  );
  const outRoute = await seedRoute({ title: "Majestic - Silk Board", stops: outStops, bus, departures: OUTBOUND_DEPARTURES });
  await seedRoute({ title: "Silk Board - Majestic", stops: retStops, bus, departures: RETURN_DEPARTURES });

  // Offer and pass
  const year = new Date().getUTCFullYear();
  await upsert(Offer, { code: "WELCOME10" }, {
    routeId: outRoute._id, name: "Welcome offer", code: "WELCOME10", discount: "10", attempt: 5, upto: 50, flat: false,
    terms: "10% off, up to ₹50, first 5 rides on this route.", picture: "",
    start_date: new Date(Date.UTC(year, 0, 1)), end_date: new Date(Date.UTC(year + 2, 11, 31)), status: true, is_deleted: false,
  });
  await upsert(Pass, { description: "Monthly commuter pass" }, {
    no_of_rides: 20, no_of_valid_days: "30", price_per_km: "4", discount: "10", description: "Monthly commuter pass", terms: "Valid for 30 days.", status: true,
  });

  console.log("Seed complete:");
  console.log(`  stops: ${stops.map((s) => s.title).join(", ")}`);
  console.log(`  routes: Majestic - Silk Board (${OUTBOUND_DEPARTURES.length} departures/day), Silk Board - Majestic (${RETURN_DEPARTURES.length}/day)`);
  console.log(`  bus: Shuttle 1 (KA01AB1234), 10 seats: 2 beside the driver + 2x2`);
  console.log(`  offer: WELCOME10   razorpay keys: ${rzpKey ? "from .env" : "NOT SET (add RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET to .env and re-run)"}`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("Seed failed:", err);
  await mongoose.disconnect();
  process.exit(1);
});
