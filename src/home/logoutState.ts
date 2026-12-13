// True while a logout is in flight: late writes (an in-flight list GET) must not put the device copy back.
let loggingOut = false;

export const isLoggingOut = () => loggingOut;
export const setLoggingOut = (v: boolean) => {
  loggingOut = v;
};
