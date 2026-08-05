'use strict';

/**
 * MQTT bridge — subscribes to a broker and relays sensor readings.
 *
 * Activate by setting BRIDGE_MODE=mqtt in .env.
 *
 * Expected MQTT topic format:
 *   {MQTT_TOPIC_PREFIX}{channel_ilon_point}
 *   e.g. "sensors/NV1" → Temperature
 *
 * Expected MQTT message format (JSON):
 *   { "value": 23.5, "unit": "°C" }
 *   OR plain numeric string: "23.5"
 */

const db = require('../db');

let mqttClient = null;

function startMqttBridge(io) {
  let mqtt;
  try {
    mqtt = require('mqtt');
  } catch {
    console.error('[Bridge/MQTT] mqtt package not installed — run: npm install mqtt');
    return;
  }

  const settings = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    settings[row.key] = row.value;
  }

  const brokerUrl    = settings.mqtt_broker    || process.env.MQTT_BROKER_URL   || 'mqtt://localhost:1883';
  const topicPrefix  = process.env.MQTT_TOPIC_PREFIX || 'sensors/';

  console.log(`[Bridge/MQTT] Connecting to ${brokerUrl}`);

  mqttClient = mqtt.connect(brokerUrl, {
    reconnectPeriod: 5000,
    connectTimeout:  10000,
  });

  mqttClient.on('connect', () => {
    console.log('[Bridge/MQTT] Connected to broker');
    io.emit('bridge:status', { mode: 'mqtt', connected: true });
    mqttClient.subscribe(`${topicPrefix}#`, (err) => {
      if (err) console.error('[Bridge/MQTT] Subscribe error:', err);
      else console.log(`[Bridge/MQTT] Subscribed to ${topicPrefix}#`);
    });
  });

  mqttClient.on('error', (err) => {
    console.error('[Bridge/MQTT] Error:', err.message);
    io.emit('bridge:status', { mode: 'mqtt', connected: false, error: err.message });
  });

  mqttClient.on('offline', () => {
    io.emit('bridge:status', { mode: 'mqtt', connected: false });
  });

  const insertReading = db.prepare(
    'INSERT INTO readings (channel_id, value, timestamp) VALUES (?, ?, ?)'
  );

  mqttClient.on('message', (topic, payload) => {
    // Extract the point name from the topic
    const pointName = topic.startsWith(topicPrefix)
      ? topic.slice(topicPrefix.length)
      : topic;

    // Find channel by ilon_point field
    const channel = db.prepare(
      'SELECT * FROM channels WHERE ilon_point = ? AND visible = 1'
    ).get(pointName);

    if (!channel) return; // no matching channel configured

    let value;
    try {
      const parsed = JSON.parse(payload.toString());
      value = typeof parsed === 'number' ? parsed : parseFloat(parsed.value);
    } catch {
      value = parseFloat(payload.toString());
    }

    if (isNaN(value)) {
      console.warn(`[Bridge/MQTT] Non-numeric payload on ${topic}: ${payload}`);
      return;
    }

    const timestamp = Math.floor(Date.now() / 1000);
    insertReading.run(channel.id, value, timestamp);

    const reading = {
      channel_id:    channel.id,
      channel_name:  channel.name,
      unit:          channel.unit,
      color:         channel.color,
      icon:          channel.icon,
      value,
      timestamp,
      min_threshold: channel.min_threshold,
      max_threshold: channel.max_threshold,
      alert: (channel.min_threshold !== null && value < channel.min_threshold)
          || (channel.max_threshold !== null && value > channel.max_threshold),
    };

    io.emit('sensor:reading', [reading]);
  });
}

function stopMqttBridge() {
  if (mqttClient) mqttClient.end(true);
}

module.exports = { startMqttBridge, stopMqttBridge };
