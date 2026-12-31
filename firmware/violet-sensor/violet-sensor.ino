// ============================================================
// Violet sensor: ESP32 + DHT22 temperature/humidity sensor.
// Violet (Settings -> Tools -> Sensors) reads http://<this-board>/data
// every minute and alerts you if an enclosure gets too hot/cold or the
// sensor goes quiet.
//
// Wiring (DHT22 / AM2302):
//   DHT22 pin 1 (VCC)  -> ESP32 3V3
//   DHT22 pin 2 (DATA) -> ESP32 GPIO 4   (+ 10k resistor from DATA to 3V3,
//                                          most DHT22 modules already have it)
//   DHT22 pin 4 (GND)  -> ESP32 GND
//
// Arduino IDE setup:
//   1. Boards Manager: install "esp32" by Espressif, pick your board (e.g. "ESP32 Dev Module").
//   2. Library Manager: install "DHT sensor library" by Adafruit (it also asks for
//      "Adafruit Unified Sensor": install that too).
//   3. Put your Wi-Fi name/password below, upload, open Serial Monitor at 115200
//      to see the board's IP address.
// ============================================================
#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <DHT.h>

// ---- Change these ----
const char* WIFI_NAME     = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* SENSOR_NAME   = "Tank 1";            // shows up in Violet
const char* HOSTNAME      = "violet-sensor-1";   // reachable as violet-sensor-1.local
#define DHT_PIN  4
#define DHT_TYPE DHT22                           // DHT11 also works (less accurate)
// ----------------------

DHT dht(DHT_PIN, DHT_TYPE);
WebServer server(80);
float lastC = NAN, lastH = NAN;
unsigned long lastRead = 0;

// DHT22 can only be read every 2 seconds: keep the last good reading
void readSensor() {
  if (millis() - lastRead < 2500 && !isnan(lastC)) return;
  float h = dht.readHumidity();
  float c = dht.readTemperature();          // Celsius
  if (!isnan(h) && !isnan(c)) { lastC = c; lastH = h; }
  lastRead = millis();
}

void handleData() {
  readSensor();
  String json = "{\"name\":\"" + String(SENSOR_NAME) + "\",";
  if (isnan(lastC)) json += "\"error\":\"sensor not reading (check wiring)\"}";
  else json += "\"temp_c\":" + String(lastC, 1) + ",\"humidity\":" + String(lastH, 0) +
               ",\"uptime_s\":" + String(millis() / 1000) + ",\"rssi\":" + String(WiFi.RSSI()) + "}";
  server.send(isnan(lastC) ? 503 : 200, "application/json", json);
}

void handleRoot() {
  readSensor();
  String page = "<h2>" + String(SENSOR_NAME) + "</h2><p>" +
    (isnan(lastC) ? String("Sensor not reading") : String(lastC, 1) + " &deg;C / " + String(lastC * 9 / 5 + 32, 1) + " &deg;F, " + String(lastH, 0) + "% humidity") +
    "</p><p>Violet reads <a href='/data'>/data</a></p>";
  server.send(200, "text/html", page);
}

void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(HOSTNAME);
  WiFi.begin(WIFI_NAME, WIFI_PASSWORD);
  Serial.print("Connecting to Wi-Fi");
  for (int i = 0; i < 60 && WiFi.status() != WL_CONNECTED; i++) { delay(500); Serial.print("."); }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) Serial.printf("Connected! In Violet, add: %s  (or %s.local)\n", WiFi.localIP().toString().c_str(), HOSTNAME);
  else Serial.println("Wi-Fi failed: check the name/password (ESP32 needs 2.4 GHz Wi-Fi).");
}

void setup() {
  Serial.begin(115200);
  dht.begin();
  connectWiFi();
  if (MDNS.begin(HOSTNAME)) MDNS.addService("http", "tcp", 80);
  server.on("/", handleRoot);
  server.on("/data", handleData);
  server.begin();
}

void loop() {
  server.handleClient();
  // Reconnect if the Wi-Fi drops (router reboot, power blip)
  static unsigned long lastCheck = 0;
  if (millis() - lastCheck > 30000) {
    lastCheck = millis();
    if (WiFi.status() != WL_CONNECTED) { WiFi.disconnect(); connectWiFi(); }
  }
}
