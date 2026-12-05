/* Public website configuration.
 * APPS_SCRIPT_URL is intentionally public: the browser needs this endpoint
 * address to load questions and send student submissions. It is not a secret.
 * Never add a spreadsheet ID, password, OAuth token, API key, or student data.
 */
window.SQL_HUB_CONFIG = Object.freeze({
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/AKfycbw7-ntC0Mq5vTTeupdBf3qd1eHBmisym6zOELxhd7ldKYrQ4m4KSJiKuvY60dJFDoAVzw/exec"
});
