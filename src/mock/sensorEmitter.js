'use strict';

const PROFILES = {
  'temperature': { base: 24.5, amplitude: 3,    noise: 0.3  },
  'humidity':    { base: 55,   amplitude: 8,    noise: 1.0  },
  'pressure':    { base: 1013, amplitude: 5,    noise: 0.5  },
  'voltage':     { base: 230,  amplitude: 4,    noise: 0.2  },
};

const channelState = {};

function getProfile(channelName) {
  const name = channelName.toLowerCase();
  for (const [key, profile] of Object.entries(PROFILES)) {
    if (name.includes(key)) return profile;
  }
  return { base: 50, amplitude: 10, noise: 1 };
}

function nextValue(channelId, channelName) {
  const profile = getProfile(channelName);
  if (!channelState[channelId]) {
    channelState[channelId] = { phase: Math.random() * Math.PI * 2, tick: 0 };
  }
  const state = channelState[channelId];
  state.tick += 1;
  const sine  = Math.sin(state.phase + state.tick * 0.05) * profile.amplitude;
  const noise = (Math.random() - 0.5) * 2 * profile.noise;
  return Math.round((profile.base + sine + noise) * 100) / 100;
}

function startMockEmitter(io, db, intervalMs = 2000) {
  console.log(`[Mock] Fake sensor emitter running every ${intervalMs}ms`);

  setInterval(() => {
    const channels = db.all(
      'SELECT id,name,unit,color,icon,min_threshold,max_threshold FROM channels WHERE visible = 1'
    );
    const timestamp = Math.floor(Date.now() / 1000);
    const readings  = [];

    for (const ch of channels) {
      const value = nextValue(ch.id, ch.name);
      db.run('INSERT INTO readings (channel_id,value,timestamp) VALUES (?,?,?)', [ch.id, value, timestamp]);

      readings.push({
        channel_id:    ch.id,
        channel_name:  ch.name,
        unit:          ch.unit,
        color:         ch.color,
        icon:          ch.icon,
        value,
        timestamp,
        min_threshold: ch.min_threshold,
        max_threshold: ch.max_threshold,
        alert: (ch.min_threshold != null && value < ch.min_threshold)
            || (ch.max_threshold != null && value > ch.max_threshold),
      });
    }

    io.emit('sensor:reading', readings);

    // Prune readings older than 24 h
    db.run('DELETE FROM readings WHERE timestamp < ?', [timestamp - 86400]);
  }, intervalMs);
}

module.exports = { startMockEmitter };
