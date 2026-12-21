const { addonBuilder, getRouter } = require('stremio-addon-sdk');

const ID_PREFIX = 'twitch-vpcs84:';
const CAT_PREFIX = 'twitch-vpcs84-cat:';
const TARGET_LIMIT = 100;
const EXCLUDED_GAMES = ['just chatting'];

let cachedToken = null;
let tokenExpiresAt = 0;

function getTwitchCredentials() {
  const clientId = process.env.TWITCH_CLIENT_ID?.trim();
  const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim();

  if (!clientId || !clientSecret) {
    throw new Error(
      'Variáveis TWITCH_CLIENT_ID ou TWITCH_CLIENT_SECRET ausentes no ambiente'
    );
  }

  return { clientId, clientSecret };
}

async function getTwitchToken(clientId, clientSecret) {
  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken;
  }

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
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

async function fetchTwitchStreams(clientId, token, limit = TARGET_LIMIT) {
  const streams = [];
  let cursor = null;

  while (streams.length < limit) {
    const url = new URL('https://api.twitch.tv/helix/streams');
    url.searchParams.set('first', '100');
    if (cursor) {
      url.searchParams.set('after', cursor);
    }

    const res = await fetch(url, {
      headers: {
        'Client-ID': clientId,
        Authorization: `Bearer ${token}`,
      },
    });

    if (!res.ok) {
      const details = await res.text();
      throw new Error(`Erro Helix streams: ${res.status} - ${details}`);
    }

    const payload = await res.json();
    const pageData = payload.data || [];

    const filtered = pageData.filter(
      (s) => !EXCLUDED_GAMES.includes((s.game_name || '').toLowerCase().trim())
    );
    streams.push(...filtered);

    cursor = payload.pagination?.cursor || null;
    if (!cursor || pageData.length === 0) break;
  }

  return streams.slice(0, limit);
}

async function fetchTopCategories(clientId, token, limit = 100) {
  const url = new URL('https://api.twitch.tv/helix/games/top');
  url.searchParams.set('first', String(Math.min(100, limit)));

  const res = await fetch(url, {
    headers: {
      'Client-ID': clientId,
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    const details = await res.text();
    throw new Error(`Erro Helix games/top: ${res.status} - ${details}`);
  }

  const payload = await res.json();
  const data = payload.data || [];

  return data.filter(
    (g) => !EXCLUDED_GAMES.includes((g.name || '').toLowerCase().trim())
  );
}

function formatBoxArt(url, width = 600, height = 800) {
  if (!url) return undefined;
  return url.replace('{width}', String(width)).replace('{height}', String(height));
}

const manifest = {
  id: 'com.vpcs84.twitch-live',
  version: '0.2.5',
  name: 'Twitch Live Catalog',
  description: 'Catálogo de transmissões ao vivo e diretório de categorias da Twitch no Stremio',
  resources: ['catalog', 'meta', 'stream'],
  types: ['tv'],
  idPrefixes: [ID_PREFIX, CAT_PREFIX],
  catalogs: [
    {
      type: 'tv',
      id: 'twitch-vpcs84-top',
      name: 'Twitch Ao Vivo',
      extra: [{ name: 'search', isRequired: false }],
    },
    {
      type: 'tv',
      id: 'twitch-vpcs84-directory',
      name: 'Twitch Diretório',
      extra: [{ name: 'search', isRequired: false }],
    },
  ],
};

const builder = new addonBuilder(manifest);

builder.defineCatalogHandler(async ({ id, extra }) => {
  try {
    const { clientId, clientSecret } = getTwitchCredentials();
    const token = await getTwitchToken(clientId, clientSecret);
    const query = extra?.search?.toLowerCase().trim();

    if (id === 'twitch-vpcs84-directory') {
      const categories = await fetchTopCategories(clientId, token, 100);
      const filtered = query
        ? categories.filter((c) => c.name.toLowerCase().includes(query))
        : categories;

      const metas = filtered.map((cat) => ({
        id: `${CAT_PREFIX}${cat.id}`,
        type: 'tv',
        name: cat.name,
        poster: formatBoxArt(cat.box_art_url, 600, 800),
        posterShape: 'poster',
        description: `Categoria da Twitch: ${cat.name}`,
      }));

      return { metas, cacheMaxAge: 300 };
    }

    const data = await fetchTwitchStreams(clientId, token, TARGET_LIMIT);
    const filtered = query
      ? data.filter(
          (s) =>
            s.user_name.toLowerCase().includes(query) ||
            s.game_name.toLowerCase().includes(query) ||
            s.title.toLowerCase().includes(query)
        )
      : data;

    const metas = filtered.map((stream) => ({
      id: `${ID_PREFIX}${stream.user_login}`,
      type: 'tv',
      name: `${stream.user_name} — ${stream.game_name || 'Live'}`,
      poster: stream.thumbnail_url
        .replace('{width}', '600')
        .replace('{height}', '900'),
      posterShape: 'regular',
      description: `${stream.title}\nEspectadores: ${stream.viewer_count}`,
    }));

    return { metas, cacheMaxAge: 180 };
  } catch (err) {
    console.error('defineCatalogHandler error:', err.message);
    return { metas: [], cacheMaxAge: 15 };
  }
});

builder.defineMetaHandler(async ({ id }) => {
  try {
    const { clientId, clientSecret } = getTwitchCredentials();
    const token = await getTwitchToken(clientId, clientSecret);

    if (id.startsWith(CAT_PREFIX)) {
      const gameId = id.slice(CAT_PREFIX.length);
      const url = new URL('https://api.twitch.tv/helix/games');
      url.searchParams.set('id', gameId);

      const res = await fetch(url, {
        headers: {
          'Client-ID': clientId,
          Authorization: `Bearer ${token}`,
        },
      });

      const { data = [] } = res.ok ? await res.json() : { data: [] };
      const game = data[0];

      if (game) {
        return {
          meta: {
            id,
            type: 'tv',
            name: game.name,
            poster: formatBoxArt(game.box_art_url, 600, 800),
            background: formatBoxArt(game.box_art_url, 1280, 720),
            posterShape: 'poster',
            description: `Explore transmissões ao vivo na categoria ${game.name} na Twitch.`,
          },
          cacheMaxAge: 300,
        };
      }

      return {
        meta: {
          id,
          type: 'tv',
          name: 'Categoria da Twitch',
          description: 'Abrir diretório na Twitch.',
        },
        cacheMaxAge: 60,
      };
    }

    if (!id.startsWith(ID_PREFIX)) return { meta: null };
    const login = id.slice(ID_PREFIX.length);

    const url = new URL('https://api.twitch.tv/helix/streams');
    url.searchParams.set('user_login', login);

    const res = await fetch(url, {
      headers: {
        'Client-ID': clientId,
        Authorization: `Bearer ${token}`,
      },
    });

    const { data = [] } = res.ok ? await res.json() : { data: [] };
    const stream = data[0];

    if (stream) {
      return {
        meta: {
          id,
          type: 'tv',
          name: `${stream.user_name} — ${stream.game_name || 'Live'}`,
          poster: stream.thumbnail_url
            .replace('{width}', '600')
            .replace('{height}', '900'),
          background: stream.thumbnail_url
            .replace('{width}', '1280')
            .replace('{height}', '720'),
          posterShape: 'regular',
          description: `${stream.title}\nEspectadores: ${stream.viewer_count}`,
        },
        cacheMaxAge: 60,
      };
    }

    return {
      meta: {
        id,
        type: 'tv',
        name: login,
        description: 'Canal da Twitch (atualmente offline ou indisponível).',
      },
      cacheMaxAge: 60,
    };
  } catch (err) {
    console.error('defineMetaHandler error:', err.message);
    return {
      meta: {
        id,
        type: 'tv',
        name: 'Twitch',
        description: 'Abrir na Twitch.',
      },
      cacheMaxAge: 30,
    };
  }
});

builder.defineStreamHandler(async ({ id }) => {
  if (id.startsWith(CAT_PREFIX)) {
    const gameId = id.slice(CAT_PREFIX.length);
    return {
      streams: [
        {
          title: 'Abrir categoria no Diretório da Twitch',
          externalUrl: `https://m.twitch.tv/directory`,
        },
      ],
    };
  }

  if (!id.startsWith(ID_PREFIX)) return { streams: [] };
  const login = id.slice(ID_PREFIX.length);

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
