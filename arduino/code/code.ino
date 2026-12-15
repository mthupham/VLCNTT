/*
- AeroSense - Dieu hoa thong minh (ESP32)
- ---------------------------------------------------------------
- Chuc nang:
-  - DHT11  (trong phong)  -> ESP -> MQTT -> Backend -> Web      (Luong 1)
-  - Web -> Backend -> MQTT -> ESP -> IR Daikin (280-bit)         (Luong 2)
-  - DS18B20 (ngoai phong) -> ESP -> LCD 16x2                    (YC01)
-  - Web server tu xay dung de cau hinh WiFi (captive portal)    (YC11/12)
 *
- Thu vien can cai (Library Manager):
-  IRremoteESP8266, DHT sensor library (+ Adafruit Unified Sensor),
-  OneWire, DallasTemperature, LiquidCrystal_I2C, PubSubClient, ArduinoJson (v7)
 *
- Noi day:
-  DHT11 DATA   -> GPIO15
-  DS18B20 DATA -> GPIO5  (can tro keo len 4.7k neu module khong co)
-  IR LED       -> GPIO4  (qua dien tro ~100-220 ohm hoac module IR)
-  LCD I2C      -> SDA GPIO21, SCL GPIO22 (dia chi 0x27, neu khong len thu 0x3F)
-  Nut BOOT (GPIO0): giu >= 3 giay de xoa WiFi, vao che do cau hinh
 *
- MQTT topic (<id> = Device ID, mac dinh "aerosense012414"):
-  PUB aerosense/<id>/sensor     {"temp_in","hum_in","temp_out","delta","rssi","uptime"}
-  PUB aerosense/<id>/status     "online" / "offline" (retained, LWT)
-  PUB aerosense/<id>/ir/state   trang thai may lanh hien tai (retained)
-  SUB aerosense/<id>/ir/cmd     {"power":true,"temp":24,"mode":"cool","fan":"auto","swing":false}
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <Preferences.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <IRremoteESP8266.h>
#include <IRsend.h>
#include <ir_Daikin.h>

// ======================== PIN & HANG SO ========================
#define PIN_DHT 15
#define PIN_DS18B20 5
#define PIN_IR 4
#define PIN_BOOT 0
#define LCD_ADDR 0x27
#define DHT_TYPE DHT11

#define SENSOR_INTERVAL_MS 5000UL  // doc cam bien + gui MQTT
#define LCD_INTERVAL_MS 1000UL
#define MQTT_RETRY_MS 5000UL
#define WIFI_CONNECT_TIMEOUT 20000UL
#define BOOT_HOLD_MS 3000UL

#define AP_SSID "AeroSense-Setup"
#define AP_PASS ""  // de trong = AP mo; dat >= 8 ky tu neu muon co mat khau

// ======================== DOI TUONG ========================
DHT dht(PIN_DHT, DHT_TYPE);
OneWire oneWire(PIN_DS18B20);
DallasTemperature ds18b20(&oneWire);
LiquidCrystal_I2C lcd(LCD_ADDR, 16, 2);
IRDaikinESP ac(PIN_IR);  // Chuan Daikin 280-bit (35 bytes)

WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);
WebServer server(80);
DNSServer dns;
Preferences prefs;

// ======================== CAU HINH LUU FLASH ========================
struct Config {
  String ssid;
  String pass;
  String mqttHost = "broker.hivemq.com";
  uint16_t mqttPort = 1883;
  String deviceId = "aerosense012414";
} cfg;

// ======================== TRANG THAI ========================
bool portalMode = false;

float tempIn = NAN, humIn = NAN, tempOut = NAN;

// Trang thai may lanh
struct AcState {
  bool power = false;
  uint8_t temp = 25;
  String mode = "cool";
  String fan = "auto";
  bool swing = false;
} acState;

String tSensor, tStatus, tIrCmd, tIrState;

unsigned long lastSensor = 0, lastLcd = 0, lastMqttTry = 0;
unsigned long bootPressStart = 0;

// ======================== LUU / DOC CAU HINH ========================
void loadConfig() {
  prefs.begin("aerosense", true);
  cfg.ssid = prefs.getString("ssid", "");
  cfg.pass = prefs.getString("pass", "");
  cfg.mqttHost = prefs.getString("mqttHost", cfg.mqttHost);
  cfg.mqttPort = prefs.getUShort("mqttPort", cfg.mqttPort);
  cfg.deviceId = prefs.getString("devId", cfg.deviceId);
  prefs.end();
}

void saveConfig() {
  prefs.begin("aerosense", false);
  prefs.putString("ssid", cfg.ssid);
  prefs.putString("pass", cfg.pass);
  prefs.putString("mqttHost", cfg.mqttHost);
  prefs.putUShort("mqttPort", cfg.mqttPort);
  prefs.putString("devId", cfg.deviceId);
  prefs.end();
}

void clearConfig() {
  prefs.begin("aerosense", false);
  prefs.clear();
  prefs.end();
}

void buildTopics() {
  String base = "aerosense/" + cfg.deviceId;
  tSensor = base + "/sensor";
  tStatus = base + "/status";
  tIrCmd = base + "/ir/cmd";
  tIrState = base + "/ir/state";
}

// ======================== LCD ========================
void lcdPrint(const String &l1, const String &l2) {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(l1.substring(0, 16));
  lcd.setCursor(0, 1);
  lcd.print(l2.substring(0, 16));
}

void updateLcd() {
  char l1[17], l2[17];
  if (isnan(tempIn)) snprintf(l1, sizeof(l1), "In  --.-C  --%%");
  else snprintf(l1, sizeof(l1), "In %4.1fC %3d%%", tempIn, isnan(humIn) ? 0 : (int)humIn);

  if (isnan(tempOut)) snprintf(l2, sizeof(l2), "Out --.-C");
  else if (!isnan(tempIn)) snprintf(l2, sizeof(l2), "Out %4.1fC d%+.1f", tempOut, tempOut - tempIn);
  else snprintf(l2, sizeof(l2), "Out %4.1fC", tempOut);

  lcd.setCursor(0, 0);
  lcd.print(String(l1) + "                ");
  lcd.setCursor(0, 1);
  lcd.print(String(l2) + "                ");
}

// ======================== DIEU KHIEN MAY LANH (IR) ========================
uint8_t modeFromString(const String &m) {
  if (m == "heat") return kDaikinHeat;
  if (m == "dry") return kDaikinDry;
  if (m == "fan") return kDaikinFan;
  if (m == "auto") return kDaikinAuto;
  return kDaikinCool;
}

uint8_t fanFromString(const String &f) {
  if (f == "low" || f == "min") return kDaikinFanMin;
  if (f == "med" || f == "mid") return kDaikinFanMed;
  if (f == "high" || f == "max") return kDaikinFanMax;
  if (f == "quiet") return kDaikinFanQuiet;
  return kDaikinFanAuto;
}

void sendIr() {
  if (acState.power) {
    ac.on();
  } else {
    ac.off();
  }
  ac.setMode(modeFromString(acState.mode));
  ac.setTemp(acState.temp);
  ac.setFan(fanFromString(acState.fan));
  ac.setSwingVertical(acState.swing);
  ac.setSwingHorizontal(acState.swing);

  ac.send();

  Serial.println("[IR] " + ac.toString());
}

void publishAcState() {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["power"] = acState.power;
  doc["temp"] = acState.temp;
  doc["mode"] = acState.mode;
  doc["fan"] = acState.fan;
  doc["swing"] = acState.swing;
  char buf[200];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(tIrState.c_str(), (const uint8_t *)buf, n, true);
}

// ======================== MQTT ========================
void mqttCallback(char *topic, byte *payload, unsigned int len) {
  String t(topic);
  String msg;
  msg.reserve(len);
  for (unsigned int i = 0; i < len; i++) msg += (char)payload[i];
  Serial.println("[MQTT] " + t + " <- " + msg);

  if (t == tIrCmd) {
    JsonDocument doc;
    if (deserializeJson(doc, msg)) {
      Serial.println("[IR] JSON loi");
      return;
    }
    if (doc["power"].is<bool>()) acState.power = doc["power"];
    if (doc["temp"].is<int>()) acState.temp = constrain((int)doc["temp"], 16, 30);
    if (doc["mode"].is<const char *>()) acState.mode = String((const char *)doc["mode"]);
    if (doc["fan"].is<const char *>()) acState.fan = String((const char *)doc["fan"]);
    if (doc["swing"].is<bool>()) acState.swing = doc["swing"];
    acState.mode.toLowerCase();
    acState.fan.toLowerCase();
    sendIr();
    publishAcState();
  }
}

void mqttConnect() {
  if (mqtt.connected() || WiFi.status() != WL_CONNECTED) return;
  if (millis() - lastMqttTry < MQTT_RETRY_MS) return;
  lastMqttTry = millis();

  String clientId = "aerosense-" + cfg.deviceId + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  Serial.print("[MQTT] Ket noi " + cfg.mqttHost + " ... ");
  // LWT: neu mat ket noi dot ngot broker se tu publish "offline"
  if (mqtt.connect(clientId.c_str(), nullptr, nullptr, tStatus.c_str(), 1, true, "offline")) {
    Serial.println("OK");
    mqtt.publish(tStatus.c_str(), "online", true);
    mqtt.subscribe(tIrCmd.c_str());
    publishAcState();
  } else {
    Serial.println("that bai, rc=" + String(mqtt.state()));
  }
}

void publishSensor() {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  if (!isnan(tempIn)) doc["temp_in"] = round(tempIn * 10) / 10.0;
  if (!isnan(humIn)) doc["hum_in"] = round(humIn * 10) / 10.0;
  if (!isnan(tempOut)) doc["temp_out"] = round(tempOut * 10) / 10.0;
  if (!isnan(tempIn) && !isnan(tempOut)) doc["delta"] = round((tempOut - tempIn) * 10) / 10.0;
  doc["rssi"] = WiFi.RSSI();
  doc["uptime"] = millis() / 1000;
  char buf[256];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(tSensor.c_str(), (const uint8_t *)buf, n, false);
  Serial.println("[MQTT] -> " + String(buf));
}

// ======================== DOC CAM BIEN ========================
void readSensors() {
  // Lay ket qua DS18B20 da request tu chu ky truoc (mat 0ms)
  float to = ds18b20.getTempCByIndex(0);
  if (to != DEVICE_DISCONNECTED_C && to > -55 && to < 125) tempOut = to;
  ds18b20.requestTemperatures();  // Gui lenh do cho chu ky ke tiep

  float h = dht.readHumidity();
  float t = dht.readTemperature();
  if (!isnan(t)) tempIn = t;
  if (!isnan(h)) humIn = h;

  Serial.printf("[SENSOR] In: %.1fC %.0f%% | Out: %.1fC\n", tempIn, humIn, tempOut);
}

// ======================== WEB SERVER CAU HINH WIFI ========================
String htmlEscape(const String &s) {
  String o;
  for (char c : s) {
    if (c == '<') o += "&lt;";
    else if (c == '>') o += "&gt;";
    else if (c == '&') o += "&amp;";
    else if (c == '"') o += "&quot;";
    else o += c;
  }
  return o;
}

const char PAGE_HEAD[] PROGMEM =
  "<!DOCTYPE html><html><head><meta charset='UTF-8'>"
  "<meta name='viewport' content='width=device-width,initial-scale=1'>"
  "<title>AeroSense Setup</title><style>"
  "body{font-family:system-ui,sans-serif;background:#f4f3ee;color:#340d1a;margin:0;padding:20px}"
  ".c{max-width:420px;margin:auto;background:#fff;border-radius:20px;padding:24px;box-shadow:0 8px 24px rgba(74,46,39,.1)}"
  "h2{margin-top:0;color:#4a2e27}label{font-size:.85rem;font-weight:600;display:block;margin:14px 0 4px}"
  "input,select{width:100%;padding:11px;border:1.5px solid #e2ded4;border-radius:12px;box-sizing:border-box;font-size:1rem}"
  "button{width:100%;margin-top:20px;padding:13px;border:0;border-radius:25px;background:#a5bcd6;color:#340d1a;font-weight:700;font-size:1rem}"
  "a{color:#4a2e27}small{color:#777}</style></head><body><div class='c'>";

void handleRoot() {
  int n = WiFi.scanNetworks(
    false,  // blocking scan
    true,   // show hidden networks
    false,  // khong gioi han passive scan
    300,    // thoi gian quet moi kenh (ms)
    0       // quet tat ca kenh
  );
  String html = FPSTR(PAGE_HEAD);
  html += "<h2>AeroSense - Cau hinh WiFi</h2><form method='POST' action='/save'>";
  html += "<label>Choose WiFi network</label>";

  html += "<select id='s' onchange=\"document.getElementById('ssid').value=this.value\">";
  html += "<option value=''>-- Scanned " + String(n) + " wifi network(s) --</option>";

  for (int i = 0; i < n; i++) {
    html += "<option value='" + htmlEscape(WiFi.SSID(i)) + "'>";
    html += htmlEscape(WiFi.SSID(i)) + " (" + String(WiFi.RSSI(i)) + " dBm)";
    html += "</option>";
  }

  html += "</select>";

  html += "<button type='button' id='btn-ref' "
          "onclick=\"this.innerText='Scanning...'; this.disabled=true; window.location.href='/?t=' + Date.now();\" "
          "style='margin-top:10px'>Refresh</button>";
  html += "<label>SSID</label><input id='ssid' name='ssid' required value='" + htmlEscape(cfg.ssid) + "'>";
  html += "<label>Wifi password</label><input name='pass' type='password' value=''>";
  html += "<label>MQTT Broker</label><input name='mh' value='" + htmlEscape(cfg.mqttHost) + "' readonly style='background-color:#eee; color:#555;'>";
  html += "<label>MQTT Port</label><input name='mp' type='number' value='" + String(cfg.mqttPort) + "' readonly style='background-color:#eee; color:#555;'>";
  html += "<label>Device ID</label><input name='id' value='" + htmlEscape(cfg.deviceId) + "' readonly style='background-color:#eee; color:#555;'>";
  html += "<button type='submit'>Save &amp; Connect </button></form>";
  html += "<p><small>Device will restart after saving..</small></p></div></body></html>";
  server.send(200, "text/html", html);
  WiFi.scanDelete();
}

void handleSave() {
  cfg.ssid = server.arg("ssid");
  cfg.pass = server.arg("pass");
  String mh = server.arg("mh");
  if (mh.length()) cfg.mqttHost = mh;
  int mp = server.arg("mp").toInt();
  if (mp > 0 && mp < 65536) cfg.mqttPort = mp;
  String id = server.arg("id");
  id.trim();
  id.replace(" ", "");
  if (id.length()) cfg.deviceId = id;
  saveConfig();

  String html = FPSTR(PAGE_HEAD);
  html += "<h2>Saved!</h2><p>Connecting with <b>" + htmlEscape(cfg.ssid) + "</b>. Restarting device...</p></div></body></html>";
  server.send(200, "text/html", html);
  delay(1500);
  ESP.restart();
}

void handleNotFound() {  // captive portal: chuyen huong moi URL ve trang cau hinh
  server.sendHeader("Location", "http://192.168.4.1/", true);
  server.send(302, "text/plain", "");
}

void startPortal() {
  portalMode = true;
  Serial.println("[PORTAL] Mo AP " AP_SSID " -> http://192.168.4.1");
  WiFi.disconnect(true);
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(AP_SSID, strlen(AP_PASS) >= 8 ? AP_PASS : nullptr);
  delay(300);
  dns.start(53, "*", WiFi.softAPIP());
  server.on("/", HTTP_GET, handleRoot);
  server.on("/save", HTTP_POST, handleSave);
  server.onNotFound(handleNotFound);
  server.begin();
  lcdPrint("Setup WiFi:", AP_SSID);
}

bool connectWiFi() {
  if (cfg.ssid.length() == 0) return false;
  Serial.println("[WIFI] Ket noi " + cfg.ssid);
  lcdPrint("Connecting to", cfg.ssid);
  WiFi.mode(WIFI_STA);
  WiFi.begin(cfg.ssid.c_str(), cfg.pass.c_str());
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < WIFI_CONNECT_TIMEOUT) {
    delay(300);
    if (digitalRead(PIN_BOOT) == LOW) break;
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("[WIFI] OK, IP = " + WiFi.localIP().toString());
    lcdPrint("WiFi OK", WiFi.localIP().toString());
    delay(1000);
    return true;
  }
  return false;
}

// ======================== NUT BOOT: RESET WIFI ========================
void checkResetButton() {
  if (digitalRead(PIN_BOOT) == LOW) {
    if (bootPressStart == 0) bootPressStart = millis();
    if (millis() - bootPressStart > BOOT_HOLD_MS) {
      Serial.println("[CFG] Xoa cau hinh WiFi");
      lcdPrint("Reset WiFi...", "");
      clearConfig();
      delay(800);
      ESP.restart();
    }
  } else {
    bootPressStart = 0;
  }
}

// ======================== SETUP / LOOP ========================
void setup() {
  Serial.begin(115200);
  pinMode(PIN_BOOT, INPUT_PULLUP);

  Wire.begin(21, 22);
  lcd.init();
  lcd.backlight();
  lcdPrint("AeroSense", "Khoi dong...");

  dht.begin();
  ds18b20.begin();
  ds18b20.setWaitForConversion(false);  // Khong treo CPU 750ms khi doc nhiet do
  ds18b20.requestTemperatures();        // Bat dau do lan dau tien

  ac.begin();

  loadConfig();
  buildTopics();

  if (!connectWiFi()) {
    startPortal();
    return;
  }

  mqtt.setServer(cfg.mqttHost.c_str(), cfg.mqttPort);
  mqtt.setCallback(mqttCallback);
  mqtt.setBufferSize(512);
  mqtt.setKeepAlive(30);
  mqtt.setSocketTimeout(2);

  updateLcd();
}

void loop() {
  checkResetButton();

  if (portalMode) {
    dns.processNextRequest();
    server.handleClient();
    return;
  }

  // WiFi rot -> thu noi lai
  static unsigned long lastWifiTry = 0;
  if (WiFi.status() != WL_CONNECTED && millis() - lastWifiTry > 10000) {
    lastWifiTry = millis();
    Serial.println("[WIFI] Mat ket noi, thu lai...");
    WiFi.reconnect();
  }

  mqttConnect();
  mqtt.loop();

  if (millis() - lastSensor >= SENSOR_INTERVAL_MS) {
    lastSensor = millis();
    readSensors();
    publishSensor();
  }

  if (millis() - lastLcd >= LCD_INTERVAL_MS) {
    lastLcd = millis();
    updateLcd();
  }
}