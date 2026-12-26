// Keep strength scoring synchronous and build the dictionaries only on the first call.
/** @type {typeof import("zxcvbn")} */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- import() would make scoring asynchronous
module.exports = (password, userInputs) => require("zxcvbn/lib/main")(password, userInputs);
