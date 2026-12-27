// The phone's More menu asks the app to show its "Sign Out?" question (App.jsx owns it).
export const SIGN_OUT_REQUEST = 'pos_sign_out_request';
export const requestSignOut = () => window.dispatchEvent(new CustomEvent(SIGN_OUT_REQUEST));
