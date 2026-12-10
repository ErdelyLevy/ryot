(function () {
  'use strict';

  if (window.ryotLampaStarted) return;
  window.ryotLampaStarted = true;

  var pendingKey = 'ryot_lampa_pending_v1';
  var endpointKey = 'ryot_lampa_webhook';
  var candidates = {};
  var sending = false;

  function notice(message) {
    Lampa.Noty.show('Ryot: ' + message);
  }

  function queue() {
    var value = Lampa.Storage.get(pendingKey, []);
    return Array.isArray(value) ? value : [];
  }

  function drain() {
    var endpoint = String(Lampa.Storage.field(endpointKey) || '').trim();
    var pending = queue();
    if (sending || !endpoint || !pending.length) return;
    if (!/^https:\/\//i.test(endpoint) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(endpoint)) {
      notice('Укажите HTTPS-адрес webhook');
      return;
    }
    sending = true;
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(pending[0].payload)
    }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var current = queue();
      if (current.length && current[0].key === pending[0].key) {
        current.shift();
        Lampa.Storage.set(pendingKey, current);
      }
      sending = false;
      notice('Отметка отправлена в очередь Ryot');
      drain();
    }).catch(function () {
      sending = false;
      notice('Не удалось отправить отметку; повторим позже');
    });
  }

  function remember(e) {
    if (!e || e.type !== 'onlong' || !e.element || !e.params) return;
    var element = e.element;
    var card = e.params.movie || {};
    var source = card.source || e.params.source || 'tmdb';
    var season = Number(element.season);
    var episode = Number(element.episode);
    var id = String(card.id || '');
    if ((source !== 'tmdb' && source !== 'cub') || !/^\d+$/.test(id) ||
        !Number.isInteger(season) || season < 0 || !Number.isInteger(episode) || episode < 1 ||
        !element.timeline || !element.timeline.hash) return;
    candidates[String(element.timeline.hash)] = {
      id: id, season: season, episode: episode, expires: Date.now() + 300000
    };
  }

  function episodeFromSeason(hash, road) {
    if (Number(road.percent) !== 95) return null;
    var active = Lampa.Activity.active();
    if (!active || active.component !== 'episodes' || !active.card) return null;
    var card = active.card;
    var source = card.source || active.source || 'tmdb';
    var id = String(card.id || '');
    var season = Number(active.season || Lampa.Utils.countSeasons(card));
    if ((source !== 'tmdb' && source !== 'cub') || !/^\d+$/.test(id) ||
        !card.original_name || !Number.isInteger(season) || season < 1) return null;
    var found = null;
    for (var episode = 1; episode <= 500; episode++) {
      var value = [season, season > 10 ? ':' : '', episode, card.original_name].join('');
      if (String(Lampa.Utils.hash(value)) !== hash) continue;
      if (found) return null;
      found = { id: id, season: season, episode: episode };
    }
    return found;
  }

  function update(e) {
    if (!e || !e.data || !e.data.road) return;
    var hash = String(e.data.hash);
    var percent = Number(e.data.road.percent);
    var item = percent === 100 ? candidates[hash] : episodeFromSeason(hash, e.data.road);
    if (!item || (item.expires && item.expires < Date.now())) return;
    delete candidates[hash];
    enqueue([item.id, item.season, item.episode].join(':'), {
      lot: 'show', progress: 100, identifier: item.id,
      show_season_number: item.season, show_episode_number: item.episode
    });
  }

  function movieMarked(e) {
    if (!e || e.where !== 'viewed' || !e.card) return;
    var card = e.card;
    var source = card.source || 'tmdb';
    var id = String(card.id || '');
    if ((source !== 'tmdb' && source !== 'cub') || !/^\d+$/.test(id) ||
        card.media_type === 'tv' || card.number_of_seasons || card.first_air_date ||
        (!card.title && card.media_type !== 'movie')) return;
    enqueue('movie:' + id, { lot: 'movie', progress: 100, identifier: id });
  }

  function enqueue(key, data) {
    var pending = queue();
    if (pending.some(function (entry) { return entry.key === key; })) return;
    pending.push({
      key: key,
      payload: {
        url: 'https://lampa.mx/',
        data: data
      }
    });
    Lampa.Storage.set(pendingKey, pending);
    drain();
  }

  function start() {
    Lampa.SettingsApi.addComponent({
      component: 'ryot_sync',
      name: 'Ryot',
      icon: '<svg width="44" height="44" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="4" width="18" height="16" rx="3" stroke="currentColor" stroke-width="2"/><path d="M10 8l6 4-6 4V8z" fill="currentColor"/></svg>'
    });
    Lampa.SettingsApi.addParam({
      component: 'ryot_sync',
      param: { name: endpointKey, type: 'input', values: '', default: '', placeholder: 'https://...' },
      field: { name: 'Webhook Ryot Browser Extension', description: 'Секретный адрес интеграции Ryot' },
      onChange: drain
    });
    Lampa.Listener.follow('torrent_file', remember);
    Lampa.Favorite.listener.follow('add', movieMarked);
    Lampa.Timeline.listener.follow('update', update);
    setInterval(drain, 60000);
    drain();
  }

  if (window.appready) start();
  else Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') start(); });
})();
