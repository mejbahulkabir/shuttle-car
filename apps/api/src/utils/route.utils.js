const {
  Setting,
  Wallet,
  Location,
  Route,
  RouteDetail,
  User,
  SearchAddress,
  Booking,
} = require("../models");
const { HelperTimeZone } = require("../helpers");
const mongoose = require("mongoose");
const { Schema } = mongoose;
const { ObjectId, ISODate } = Schema;
const moment = require("moment-timezone");

module.exports = {
  findRouteMatched: async (
    currentDate,
    pickup_long,
    pickup_lat,
    drop_long,
    drop_lat
  ) => {
    try {
      const start_point = await Location.findByCoordinates(
        pickup_long,
        pickup_lat
      );
      const end_point = await Location.findByCoordinates(drop_long, drop_lat);

      const getRouteDetail = await RouteDetail.find({
        locationId: { $in: [start_point._id, end_point._id] },
      }).lean();
      return getRouteDetail;
      //  return getRouteDetail.length > 0 ? getRouteDetail : 0;
    } catch (err) {
      return 0;
    }
  },
  findRouteNearBy: async (from, to) => {
    try {
      var location1 = await Location.nearBy(loc1.location.coordinates, 5); // near 5 km fetch data
      var location2 = await Location.nearBy(loc2.location.coordinates, 5); // near 5 km fetch data
    } catch (err) {
      res.status(401).json({
        status: false,
        message: "Location not found",
        errorMessage: err.message,
      });
    }
  },
  /**
   * Adds seat_status ("booked" | "empty") to every seat of a layout.
   * combine_seats is six columns: left_1, left_2, left_3, right_1, right_2, right_3.
   * front_seats are the seats next to the driver (empty for layouts without them).
   */
  checkSeatAvailablity: async (
    busscheduleId,
    busId,
    seat_numbers,
    combine_seats,
    front_seats,
    currentDate
  ) => {
    const bookedSeats = await Booking.bookingExists(
      busscheduleId,
      busId,
      seat_numbers,
      currentDate
    );
    const withStatus = (seats) =>
      (seats || []).map((seat) => ({
        ...seat,
        seat_status: bookedSeats.includes(seat.seat_no) ? "booked" : "empty",
      }));

    return {
      combine_seats: Array.from({ length: 6 }, (_, i) => withStatus(combine_seats?.[i])),
      front_seats: withStatus(front_seats),
    };
  },
};
