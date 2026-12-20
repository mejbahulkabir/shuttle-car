const Razorpay = require("razorpay");
const mongoose = require("mongoose");
const moment = require("moment-timezone");
const { nanoid } = require("nanoid");
const {
  validatePaymentVerification,
} = require("razorpay/dist/utils/razorpay-utils");
const { paymentGateway } = require("../../utils/utils");
const {
  Payment,
  UserNotification,
  Booking,
  BookingLog,
} = require("../../models");
const walletService = require("../wallet.service");
const { user } = require("../../notifications");
const { HelperCustom } = require("../../helpers");
const { enqueueSendSMS } = require("../../queues/sms.queue");

/**
 * Razorpay flow
 * - Android app (checkout=sdk): an order is created, Razorpay's own checkout opens inside the
 *   app, and the app posts the signed result to /payments/razorpay-verify.
 * - Any other client: a payment link is created and the browser returns to /payments/verify.
 * When a webhook is registered, Razorpay also reports the payment to /payments/razorpay-webhook.
 * All of them end in settle(), which applies a paid order or link exactly once.
 */

// Read the keys on every call so a changed key works without a restart.
const gateway = async () => {
  const setting = await paymentGateway("Razorpay");
  return {
    razorpay: new Razorpay({ key_id: setting.key, key_secret: setting.secret }),
    key: setting.key,
    secret: setting.secret,
    currency: setting.currency || "INR",
  };
};

const errorText = (err) => err?.error?.description || err?.message || err;

/**
 * Order for the in-app checkout. An unpaid order for the same booking and amount is used
 * again: Razorpay accepts one payment per order, so a retry can never charge twice.
 */
const createOrder = async (amount, userDetail, customer) => {
  const { razorpay, key, currency } = await gateway();
  const paise = Math.round(parseFloat(amount) * 100);
  let order = null;
  const open = userDetail.bookingId && (await openPayment(userDetail.bookingId));
  if (open && open.orderId.startsWith("order_")) {
    const previous = await razorpay.orders.fetch(open.orderId).catch(() => null);
    if (previous && previous.status !== "paid" && previous.amount === paise) order = previous;
  }
  if (!order) {
    order = await razorpay.orders.create({
      amount: paise,
      currency,
      receipt: userDetail.orderId,
      payment_capture: true,
      notes: paymentNotes(userDetail),
    });
  }
  return {
    id: order.id,
    codeStatus: true,
    checkout: {
      key,
      order_id: order.id,
      amount: paise,
      currency,
      name: DEFAULT_APPNAME,
      description: userDetail.description,
      prefill: { contact: customer.contact, email: customer.email || "" },
    },
  };
};

const paymentNotes = (userDetail) => ({
  type: userDetail.type,
  orderId: userDetail.orderId,
  booking_pnr_no: userDetail.pnr_no ? String(userDetail.pnr_no) : "",
  bookingLogId: userDetail.bookingLogId ? userDetail.bookingLogId.toString() : "",
});

/**
 * Create an order (userDetail.checkout === "sdk") or a payment link
 * @param amount rupees
 * @param userDetail
 * **/
const initiatePay = async (amount, userDetail) => {
  try {
    const customer = {
      name: `${userDetail.firstname || ""} ${userDetail.lastname || ""}`.trim(),
      contact: `+${String(userDetail.country_code || "91").replace("+", "")}${userDetail.phone}`,
    };
    if (userDetail.email) customer.email = userDetail.email;
    if (userDetail.checkout === "sdk") return await createOrder(amount, userDetail, customer);

    const { razorpay, currency } = await gateway();
    const response = await razorpay.paymentLink.create({
      amount: Math.round(parseFloat(amount) * 100), // paise
      currency,
      accept_partial: false,
      reference_id: userDetail.orderId,
      description: userDetail.description,
      customer,
      notify: { sms: false, email: false }, // the app opens the link itself
      reminder_enable: false,
      notes: paymentNotes(userDetail),
      callback_url: `${process.env.BASE_URL}api/payments/verify?type=${userDetail.type}&payment_name=${userDetail.payment_name}`,
      callback_method: "get",
      options: {
        checkout: {
          name: DEFAULT_APPNAME,
        },
      },
    });
    return response ? { ...response, codeStatus: true } : { codeStatus: false };
  } catch (err) {
    console.error("Razorpay payment could not be started:", errorText(err));
    return { codeStatus: false };
  }
};

// The payment is already applied; a failed message must not undo it.
// Never throws. Call it without await: the customer is waiting for the payment result.
const notify = async (customer, type, title, content, sms) => {
  if (!customer || !customer.device_token) return;
  try {
    await user.UserNotification(title, content, "", customer.device_token);
    await UserNotification.create(type, title, content, customer._id, {});
    await enqueueSendSMS({
      mobiles: `${customer.country_code ?? "91"}${customer.phone}`,
      ...sms,
    });
  } catch (err) {
    console.error("Payment notification not sent:", err.message);
  }
};

const applyTrip = async (payment) => {
  const booking = await Booking.findById(payment.bookingId[0]).lean();
  if (!booking) return { refund: "The booking was not found." };
  if (booking.travel_status !== "PROCESSING") {
    return { refund: `This booking is already ${booking.travel_status.toLowerCase()}.` };
  }
  const sold = await Booking.bookingExists(
    booking.busscheduleId,
    booking.busId,
    (booking.seat_nos || []).join(","),
    booking.bus_depature_date,
  );
  if (sold.length) {
    await Booking.updateOne(
      { _id: booking._id, travel_status: "PROCESSING" },
      { travel_status: "CANCELLED" },
    );
    return { refund: `Seat(s) ${[...new Set(sold)].join(", ")} were booked by someone else while you were paying.` };
  }
  const confirmed = await Booking.findOneAndUpdate(
    { _id: booking._id, travel_status: "PROCESSING" },
    { travel_status: "SCHEDULED", payment_mode: "ONLINE" },
    { returnDocument: "after" },
  );
  if (!confirmed) return { refund: "This booking has already been paid." };

  const bookingDate = moment(
    `${confirmed.start_date} ${confirmed.start_time}`,
    "YYYY-MM-DD hh:mm A",
  ).format(`${DEFAULT_DATEFORMAT} ${DEFAULT_TIMEFORMAT}`);
  notify(
    payment.userId,
    "trip",
    "Booking Confirmed",
    `Thank you for booking the ${DEFAULT_APPNAME} for ${bookingDate}. Your PNR number is ${confirmed.pnr_no}. Please show your ticket QR code to the driver when boarding. We will send you the driver's details in the ticket when the shuttle's trip begins.`,
    {
      template_id: "69132272c353dd2e57686cba",
      bookingDate,
      pnrno: confirmed.pnr_no,
    },
  );
  return { message: "Payment successful. Your booking is confirmed." };
};

const applyPass = async (payment) => {
  const log = await BookingLog.findById(payment.bookingLogId).lean();
  if (!log) return { refund: "The pass request was not found." };

  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const bookingIds = await HelperCustom.generateSinglePass(
      log.booking_date,
      "SCHEDULED",
      log.payment_mode,
      log.userId,
      log.busId,
      log.busScheduleId,
      log.routeId,
      log.pickupId,
      log.dropoffId,
      log.seat_no,
      log.has_return,
      log.passId,
      log.pass_no_of_rides,
      log.ip,
      session,
    );
    if (!Array.isArray(bookingIds)) {
      await session.abortTransaction();
      console.error("generateSinglePass failed:", bookingIds);
      return { refund: "The pass could not be created." };
    }
    await Payment.updateOne({ _id: payment._id }, { bookingId: bookingIds }, { session });
    await session.commitTransaction();
  } catch (err) {
    if (session.inTransaction()) await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }

  const start = moment(log.booking_date).tz(DEFAULT_TIMEZONE);
  const startDate = start.format(DEFAULT_DATEFORMAT);
  const endDate = start
    .clone()
    .add(parseInt(log.pass_no_of_rides), "days")
    .format(DEFAULT_DATEFORMAT);
  notify(
    payment.userId,
    "trip",
    "Booking Confirmed",
    `Thank you for booking the ${DEFAULT_APPNAME} for ${startDate} to ${endDate}. Please show your ticket QR code to the driver when boarding. We will send you the driver's details in the ticket when the shuttle's trip begins.`,
    { template_id: "6916d2baf03eac004005af54", startDate, endDate },
  );
  return { message: "Payment successful. Your pass is confirmed." };
};

// Money was taken but there is nothing to give for it: return it to the wallet.
const creditBack = async (payment, reason, amount = payment.amount) => {
  if (reason) await Payment.updateOne({ _id: payment._id }, { reason });
  await Payment.create({
    bookingId: payment.bookingId,
    walletId: payment.walletId,
    userId: payment.userId?._id,
    orderId: "order_" + nanoid(10),
    payment_type: "refund",
    payment_status: "Refunded",
    method: "wallet",
    amount,
    title: "Online payment returned to wallet.",
    type: 0,
  });
  // Last, so that a retry after an error can never credit twice.
  await walletService.creditWallet(payment.walletId, amount);
};

/**
 * Apply an order or link that Razorpay reports as paid. Safe to call any number of times.
 * @param orderId Razorpay order or link id
 * @param paid Razorpay payment: { id, method, amount (paise) }
 * @return {Promise<{success: boolean, message: string}>}
 */
const settle = async (orderId, paid) => {
  const paymentId = paid.id;
  const method = paid.method || "online";
  const received = paid.amount ? paid.amount / 100 : undefined;
  const byOrder = { $or: [{ orderId }, { oldOrderIds: orderId }] };
  // Claim the payment first, so the browser return and the webhook cannot both apply it.
  const payment = await Payment.findOneAndUpdate(
    { ...byOrder, payment_status: { $in: ["Processing", "Failed"] } },
    {
      payment_status: "Completed",
      paymentId,
      passed: "paid",
      payment_created: moment().unix(),
      method,
    },
    { returnDocument: "after" },
  )
    .populate({ path: "userId", select: "device_token phone country_code" })
    .lean();

  if (!payment) {
    const done = await Payment.findOne(byOrder).lean();
    if (!done || done.payment_status !== "Completed") {
      console.error(`Razorpay payment ${paymentId}: no payment record for ${orderId}`);
      return { success: false, message: "Payment not found." };
    }
    if (done.paymentId && done.paymentId !== paymentId) {
      // A second payment for something already paid. The $ne makes sure it is returned once.
      const extra = await Payment.updateOne(
        { _id: done._id, extraPaymentIds: { $ne: paymentId } },
        { $push: { extraPaymentIds: paymentId } },
      );
      if (extra.modifiedCount) {
        await creditBack({ ...done, userId: { _id: done.userId } }, null, received);
      }
      return { success: true, message: "This was already paid. The second payment was added to your wallet." };
    }
    return done.reason
      ? { success: false, message: `${done.reason} The amount was added to your wallet.` }
      : { success: true, message: "Payment successful." };
  }

  try {
    if (payment.payment_type === "wallet") {
      await walletService.updateBalance(payment);
      return { success: true, message: "Payment successful. Money added to your wallet." };
    }
    const short =
      received !== undefined &&
      Math.round(received * 100) < Math.round(parseFloat(payment.amount) * 100);
    const result = short
      ? { refund: "The fare changed after this payment was started." }
      : payment.payment_type === "pass"
        ? await applyPass(payment)
        : await applyTrip(payment);
    if (!result.refund) return { success: true, message: result.message };

    await creditBack(payment, result.refund, received);
    return { success: false, message: `${result.refund} The amount was added to your wallet.` };
  } catch (err) {
    // Release the claim so the next webhook call or return visit can try again.
    console.error(`Razorpay payment ${paymentId} could not be applied:`, err);
    await Payment.updateOne({ _id: payment._id }, { payment_status: "Processing" });
    return { success: false, retry: true, message: "Payment received, but it is still being confirmed. Please check again in a few minutes." };
  }
};

// The signature already proves the payment, so a failed lookup only loses the details.
const paymentDetails = async (razorpay, id) => {
  const details = await razorpay.payments.fetch(id).catch(() => null);
  return { ...details, id };
};

/**
 * Result of the in-app checkout, posted by the app.
 */
const verifyOrder = async ({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) => {
  try {
    const { secret, razorpay } = await gateway();
    const valid = validatePaymentVerification(
      { order_id: razorpay_order_id, payment_id: razorpay_payment_id },
      razorpay_signature,
      secret,
    );
    if (!valid) return { success: false, message: "Payment could not be verified." };
    return await settle(
      razorpay_order_id,
      await paymentDetails(razorpay, razorpay_payment_id),
    );
  } catch (err) {
    console.error("Razorpay verification failed:", errorText(err));
    return { success: false, message: "Payment could not be verified." };
  }
};

/**
 * Browser return after payment (callback_url).
 */
const paymentVerification = async (query) => {
  try {
    const { secret, razorpay } = await gateway();
    const valid = validatePaymentVerification(
      {
        payment_link_id: query.razorpay_payment_link_id,
        payment_id: query.razorpay_payment_id,
        payment_link_reference_id: query.razorpay_payment_link_reference_id,
        payment_link_status: query.razorpay_payment_link_status,
      },
      query.razorpay_signature,
      secret,
    );
    // A valid signature is not enough: the link must actually be paid.
    if (!valid || query.razorpay_payment_link_status !== "paid") {
      return { success: false, message: "Payment was not completed." };
    }
    return await settle(
      query.razorpay_payment_link_id,
      await paymentDetails(razorpay, query.razorpay_payment_id),
    );
  } catch (err) {
    console.error("Razorpay verification failed:", errorText(err));
    return { success: false, message: "Payment could not be verified." };
  }
};

/**
 * Webhook events: "payment.captured", "order.paid" and "payment_link.paid" are supported.
 * The caller has already checked the signature.
 */
const handleWebhook = async ({ event, payload }) => {
  const paid = payload?.payment?.entity;
  if (event === "payment_link.paid") {
    return settle(payload.payment_link.entity.id, paid);
  }
  if (event === "payment.captured" || event === "order.paid") {
    if (
      await Payment.exists({
        $or: [{ orderId: paid.order_id }, { oldOrderIds: paid.order_id }],
      })
    ) {
      return settle(paid.order_id, paid);
    }
    // Paid through a link: the payment itself does not name it, so ask Razorpay.
    const { razorpay } = await gateway();
    const found = await razorpay.api.get({
      url: "/payment_links",
      data: { payment_id: paid.id },
    });
    const link = found.payment_links?.[0];
    return link && link.status === "paid"
      ? settle(link.id, paid)
      : null;
  }
  // A failed attempt ends nothing: the customer can retry the same order or link.
  return null;
};

const openPayment = (bookingId) =>
  Payment.findOne(
    { bookingId: { $in: [bookingId] }, payment_status: "Processing", orderId: /^(plink|order)_/ },
    "orderId",
  ).lean();

/**
 * Look at the customer's earlier attempt before they pay again or another way. If it turns
 * out to be paid already, apply it; an unpaid link is cancelled.
 * @return {Promise<object|null>} the settle result when it was already paid, otherwise null
 */
const closeEarlierPayment = async (bookingId) => {
  const open = await openPayment(bookingId);
  if (!open) return null;
  const { orderId } = open;
  try {
    const { razorpay } = await gateway();
    if (orderId.startsWith("order_")) {
      const { items } = await razorpay.orders.fetchPayments(orderId);
      const paid = items.find((p) => p.status === "captured");
      return paid ? await settle(orderId, paid) : null;
    }
    const link = await razorpay.paymentLink.fetch(orderId);
    if (link.status === "paid") {
      const paid = link.payments[0];
      return await settle(orderId, { ...paid, id: paid.payment_id });
    }
    if (link.status === "created") await razorpay.paymentLink.cancel(orderId);
  } catch (err) {
    console.error(`Razorpay payment ${orderId} could not be checked:`, errorText(err));
  }
  return null;
};

module.exports = {
  initiatePay,
  paymentVerification,
  verifyOrder,
  handleWebhook,
  closeEarlierPayment,
};
