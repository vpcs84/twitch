const { addonBuilder, getRouter } = require('stremio-addon-sdk');

const TWITCH_CLIENT_ID = process.env.TWITCH_CLIENT_ID?.trim();
const TWITCH_CLIENT_SECRET = process.env.TWITCH_CLIENT_SECRET?.trim();

let cachedToken = null;
let tokenExpiresAt = 0;
let loggedEnvCheck = false;

function logEnvDiagnostics() {
  if (loggedEnvCheck) return;
  loggedEnvCheck = true;

  console.log('Twitch env check:', {
    hasId: Boolean(TWITCH_CLIENT_ID),
    idLen: TWITCH_CLIENT_ID ? TWITCH_CLIENT_ID.length : 0,
    hasSecret: Boolean(TWITCH_CLIENT_SECRET),
    secretLen: TWITCH_CLIENT_SECRET ? TWITCH_CLIENT_SECRET.length : 0,
  });
}

async function getTwitchToken() {
  logEnvDiagnostics();

  if (!TWITCH_CLIENT_ID || !TWITCH_CLIENT_SECRET) {
    throw new Error(
      'Variáveis TWITCH_CLIENT_ID ou TWITCH_CLIENT_SECRET ausentes no ambiente'
    );
  }

  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken;
  }

  const params = new URLSearchParams({
    client_id: TWITCH_CLIENT_ID,
    client_secret: TWITCH_CLIENT_SECRET,
    grant_type: 'client_credentials',
  });

  const res = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });

  if (!res.ok) {
    const details = await res.text();
    throw new Error(`Falha ao obter token Twitch: ${res.status} - ${details}`);
  }

  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiresAt = Date.now() + (data.expires_in - 60) * 1000;
  return cachedToken;
}

const manifest = {
  id: 'org.exemplo.twitch',
  version: '0.1.1',
  name: 'Twitch Live Catalog',
  description: 'Catálogo de transmissões ao vivo da Twitch no Stremio',
  resources: ['catalog', 'stream'],
  types: ['tv'],
  idPrefixes: ['tw:'],
  catalogs: [
    {
      type: 'tv',
      id: 'twitch-top',
      name: 'Twitch Ao Vivo',
      extra: [{ name: 'search', isRequired: false }],
    },
  ],
};

const builder = new addonBuilder(manifest);

builder.defineCatalogHandler(async ({ extra }) => {
  try {
    const token = await getTwitchToken();
    const url = new URL('https://api.twitch.tv/helix/streams');
    url.searchParams.set('first', '20');

    const res = await fetch(url, {
      headers: {
        'Client-ID': TWITCH_CLIENT_ID,
        Authorization: `Bearer ${token}`,
      },
    });

    if (!res.ok) {
      const details = await res.text();
      console.error(`Erro Helix streams: ${res.status} - ${details}`);
      return { metas: [], cacheMaxAge: 30 };
    }

    const { data = [] } = await res.json();
    const query = extra?.search?.toLowerCase().trim();

    const filtered = query
      ? data.filter(
          (s) =>
            s.user_name.toLowerCase().includes(query) ||
            s.game_name.toLowerCase().includes(query) ||
            s.title.toLowerCase().includes(query)
        )
      : data;

    const metas = filtered.map((stream) => ({
      id: `tw:${stream.user_login}`,
      type: 'tv',
      name: `${stream.user_name} — ${stream.game_name || 'Live'}`,
      poster: stream.thumbnail_url
        .replace('{width}', '600')
        .replace('{height}', '900'),
      posterShape: 'regular',
      description: `${stream.title}\nEspectadores: ${stream.viewer_count}`,
    }));

    return { metas, cacheMaxAge: 120 };
  } catch (err) {
    console.error('defineCatalogHandler error:', err.message);
    return { metas: [], cacheMaxAge: 15 };
  }
});

builder.defineStreamHandler(async ({ id }) => {
  if (!id.startsWith('tw:')) return { streams: [] };
  const login = id.replace('tw:', '');

  return {
    streams: [
      {
        title: 'Abrir na Twitch',
        externalUrl: `https://www.twitch.tv/${login}`,
      },
    ],
  };
});

const router = getRouter(builder.getInterface());

module.exports = (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    return res.end();
  }

  router(req, res, () => {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Not found' }));
  });
};
