const { Setting, PaymentGateway } = require("../../models");
const { paymentGateway } = require("../../utils/utils");

module.exports = {
  appSettings: async (req, res) => {
    try {
      const getSetting = await Setting.aggregate([
        {
          $project: {
            _id: 0,
            name: "$general.name",
            address: "$general.address",
            email: "$general.email",
            phone: "$general.phone",
            default_country: "$general.default_country",
            default_currency: "$general.default_currency",
            timezone: "$general.timezone",
            date_format: "$general.date_format",
            time_format: "$general.time_format",
            google_key: "$general.google_key",
            fee: "$general.fee",
            tax: "$general.tax",
            logo: "$general.logo",
			light_logo:"$general.light_logo",
			dark_logo:"$general.dark_logo",
            api_base_url: "$general.api_base_url",
            background_location_update_interval:
              "$app.background_location_update_interval",
            driver_online_location_update_interval:
              "$app.driver_online_location_update_interval",
            refund_type: "$refunds.type",
            refund_amount: "$refunds.amount",
            refund_contents: "$refunds.contents",
            otp_validation_via: "$notifications.otp_validation_via",
            firebase_customer_secret_key: "$notifications.customer_secret_key",
            firebase_driver_secret_key: "$notifications.driver_secret_key",
            apple_key_id: "$notifications.apple_key_id",
            apple_team_id: "$notifications.apple_team_id",
            apple_key: "$notifications.apple_key",
            privacy_policy_url: "$privacypolicy",
            term_conditions_url: "$terms",
            referral_policy: 1,
          },
        },
      ]);

      const getEnabledPayment = await PaymentGateway.findOne({ name: "is_enabled", value: "1" });
      const convertedObject = {};
      const getPayments = getEnabledPayment
        ? await paymentGateway(getEnabledPayment.site)
        : {};
      Object.entries(getPayments).forEach(([name, value]) => {
        // Never send gateway secrets to the app; public key ids are fine.
        if (/secret|password|access_token|hash|webhook/i.test(name)) return;
        convertedObject[name] = value;
      });
      getSetting[0].default_payment = getEnabledPayment ? getEnabledPayment.site : "";
      getSetting[0].payments = convertedObject;
      res.status(200).json({
        status: true,
        message: "get settings data",
        data: getSetting[0],
      });
    } catch (err) {
      res.status(400).json({
        status: false,
        title: "Settings Error",
        message: "Something went wrong during Settings process.",
        errorMessage: err.message,
      });
    }
  },
};
