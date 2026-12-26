// Keep strength scoring synchronous while splitting the ~800 KB zxcvbn dictionaries into a lazy
// chunk loaded on demand by routes that score passwords.
/** @type {typeof import("zxcvbn") | null} */
let impl = null;
/** @type {Promise<typeof import("zxcvbn")> | null} */
let loading = null;

function load() {
  if (impl != null) {
    return Promise.resolve(impl);
  }
  loading ??= import("zxcvbn/lib/main").then((mod) => {
    impl = mod.default ?? mod;
    return impl;
  });
  return loading;
}

function lazyZxcvbn(password, userInputs) {
  if (impl == null) {
    void load();
    throw new Error("zxcvbn dictionary chunk has not finished loading");
  }
  return impl(password, userInputs);
}

lazyZxcvbn.load = load;
module.exports = lazyZxcvbn;
