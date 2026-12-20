const { Wallet, UserNotification } = require("../models");
const { user } = require("../notifications");
const { enqueueSendSMS } = require("../queues/sms.queue");
/**
 * Add money in one step, so simultaneous credits are not lost and paise are kept.
 * Throws when nothing was credited.
 * **/
const creditWallet = async (walletId, amount) => {
  const credit = Math.round(parseFloat(amount) * 100) / 100;
  if (!(credit > 0)) throw new Error(`Invalid wallet credit: ${amount}`);
  const wallet = await Wallet.findByIdAndUpdate(
    walletId,
    [{ $set: { amount: { $round: [{ $add: ["$amount", credit] }, 2] } } }],
    { returnDocument: "after", updatePipeline: true },
  ).populate({
    path: "users",
    select: "firstname lastname device_token phone country_code",
  });
  if (!wallet) throw new Error(`Wallet ${walletId} not found`);
  return wallet;
};

/**
 * Credit a completed wallet recharge and tell the customer.
 * **/
const updateBalance = async (payment) => {
  const updatedWallet = await creditWallet(payment.walletId, payment.amount);
  notifyRecharge(payment, updatedWallet); // not awaited: the customer is waiting for the result
  return updatedWallet;
};

// Never throws: the money is already in the wallet.
const notifyRecharge = async (payment, updatedWallet) => {
  try {
    if (updatedWallet.users && updatedWallet.users.device_token) {
      const title = "Wallet Recharge Successful";
      const content = `Hey ${updatedWallet.users.firstname} ${updatedWallet.users.lastname}, Amount ${DEFAULT_CURRENCY} ${payment.amount} has been added in your ${DEFAULT_APPNAME} wallet. Your new balance is ${DEFAULT_CURRENCY} ${updatedWallet.amount}.`;
      await user.UserNotification(
        title,
        content,
        "",
        updatedWallet.users.device_token,
      ); //title,message,data,token
      await UserNotification.create(
        "wallet",
        title,
        content,
        updatedWallet.users._id,
        {},
      );

      const payload = {
        template_id: "6913229bb1916b781e78f7c4",
        mobiles: `${updatedWallet.users.country_code ?? "91"}${updatedWallet.users.phone}`,
        fullname: `${updatedWallet.users.firstname} ${updatedWallet.users.lastname}`,
        amount: `${DEFAULT_CURRENCY}${payment.amount}`,
        totaAmount: `${DEFAULT_CURRENCY}${updatedWallet.amount}`,
      };
      await enqueueSendSMS(payload);
    }
  } catch (err) {
    console.error("Wallet recharge notification not sent:", err.message);
  }
};

/**
 *  update the referral amount
 * @param {Number} amount
 * @return Object
 * ***/
const updateReferAmount = async (amount, date, reffby, referFrom) => {
  try {
    const newcredit = {
      amount: amount,
      status: false,
      date_of_reg: new Date(),
      date_of_exp: date,
      referedto: referFrom,
    };
    if (await this.exists({ refercode: reffby })) {
      const cref = await this.updateOne(
        { refercode: reffby },
        { $push: { credit: [newcredit] } },
      );
      return cref;
    }
  } catch (err) {
    return err;
  }
};

module.exports = {
  updateReferAmount,
  updateBalance,
  creditWallet,
};
