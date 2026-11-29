/* API base URL automatically uses the local backend during development and Render in production. */
(function () {
  const host = window.location.hostname;
  const isLocal = host === "127.0.0.1" || host === "localhost" || window.location.protocol === "file:";
  window.SARISENSE_API = isLocal
    ? "http://127.0.0.1:5000"
    : "https://sarisense-api.onrender.com";
})();
