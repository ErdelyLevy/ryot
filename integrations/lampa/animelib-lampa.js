/* AnimeLib for Lampa — experimental 0.1.2; ES5 syntax */
(function () {
    'use strict';
    var API = 'https://api.cdnlibs.org/api';
    var SITE = 'https://animelib.org/ru/anime/';
    function notify(s) { Lampa.Noty.show('AnimeLib: ' + s); }
    function errorDetails(x, status) {
        var code = x && x.status || 0;
        var server = x && x.getResponseHeader ? x.getResponseHeader('server') : '';
        return 'HTTP ' + code + ' / ' + status + (server ? ' / ' + server : '');
    }
    function openSite() {
        window.open('https://animelib.org/', '_blank');
    }
    function request(path, ok) {
        $.ajax({url: API + path, dataType: 'json', timeout: 15000,
            headers: {'Site-Id': '5', 'Accept': 'application/json'}})
            .done(function (r) {
                if (r && r.data != null) ok(r.data, r.meta || {});
                else notify('API: неизвестный формат JSON');
            })
            .fail(function (x, status) {
                var info = errorDetails(x, status);
                console.warn('[AnimeLib] request failed', path.split('?')[0], info);
                notify(x.status === 403 ? 'HTTP 403: сервер отказал в доступе' :
                    !x.status ? 'Нет HTTP-ответа: сеть или CORS' :
                    'API: ' + info);
                Lampa.Select.show({title: 'AnimeLib: ' + info, items: [
                    {title: 'Проверить доступ к API', action: diagnose},
                    {title: 'Открыть сайт AnimeLib', action: openSite}
                ], onSelect: function (item) { item.action(); },
                onBack: function () { Lampa.Controller.toggle('full'); }});
            });
    }
    function diagnose() {
        $.ajax({url: API + '/anime?limit=1', dataType: 'json', timeout: 15000,
            headers: {'Site-Id': '5', 'Accept': 'application/json'}})
            .done(function (r) {
                notify('Диагностика: HTTP 200; ' + (r && r.data != null ? 'JSON data получен' : 'неизвестный JSON'));
            })
            .fail(function (x, status) {
                var result = errorDetails(x, status);
                console.warn('[AnimeLib] diagnostic', result);
                notify('Диагностика: ' + result + '. HTTP 0 может означать CORS.');
            });
    }
    function select(title, items, callback, back) {
        if (!items.length) { notify('Нет результатов'); return; }
        Lampa.Select.show({title: title, items: items, onSelect: callback,
            onBack: back || function () { Lampa.Controller.toggle('full'); }});
    }
    function label(a) { return [a.rus || a.name || a.eng || a.slug_url, a.eng, a.release_year || a.year].filter(Boolean).join(' · '); }
    function direct(s) {
        if (typeof s !== 'string') return '';
        if (s.indexOf('//') === 0) s = 'https:' + s;
        return /^https:\/\//i.test(s) && /\.(mp4|m3u8|mpd)(?:[?#]|$)/i.test(s) ? s : '';
    }
    function streams(data) {
        var out = [], seen = {};
        function walk(v, name, depth) {
            if (!v || depth > 7) return;
            if (typeof v === 'string') {
                var u = direct(v);
                if (u && !seen[u]) { seen[u] = true; out.push({title: name || 'Видео', url: u}); }
            } else if (Array.isArray(v)) v.forEach(function (x) { walk(x, name, depth + 1); });
            else if (typeof v === 'object') {
                var n = [v.team && v.team.name, v.quality || v.label].filter(Boolean).join(' · ') || name;
                Object.keys(v).forEach(function (k) {
                    if (/^(video|videos|sources|files|url|src|file|link|players|\d{3,4}p?)$/i.test(k)) walk(v[k], /^\d/.test(k) ? n + ' ' + k : n, depth + 1);
                });
            }
        }
        walk(data, '', 0); return out;
    }
    function episode(a, e, card) {
        request('/episodes/' + encodeURIComponent(e.id), function (d) {
            var items = streams(d);
            if (!items.length) { notify('API не предоставил прямой видеопоток. Откройте тайтл на AnimeLib.'); return; }
            select('AnimeLib · серия ' + e.number, items, function (s) {
                Lampa.Player.play({url: s.url, title: label(a) + ' · серия ' + e.number, card: card});
            }, function () { episodes(a, card); });
        });
    }
    function episodes(a, card) {
        var all = [], page = 1;
        function next() {
            request('/episodes?anime_id=' + encodeURIComponent(a.id) + '&limit=60&page=' + page, function (d, meta) {
                if (!Array.isArray(d)) { notify('Неизвестный формат эпизодов'); return; }
                d.forEach(function (x) { if (!all.some(function (y) { return y.id === x.id; })) all.push(x); });
                if (meta.last_page && page < meta.last_page && page < 30) { page++; next(); return; }
                all.sort(function (x, y) { return Number(x.number) - Number(y.number); });
                var items = all.map(function (e) { return {title: 'Серия ' + e.number + (e.name ? ' · ' + e.name : ''), episode: e}; });
                select('AnimeLib · ' + label(a), items, function (x) { episode(a, x.episode, card); }, function () { search(card); });
            });
        } next();
    }
    function search(card) {
        var q = card.original_name || card.original_title || card.name || card.title;
        if (!q) { notify('Нет названия'); return; }
        function find(query, fallback) {
            request('/anime?q=' + encodeURIComponent(query) + '&limit=30', function (d) {
                if (!Array.isArray(d)) { notify('Неизвестный формат поиска'); return; }
                if (!d.length && fallback && fallback !== query) { find(fallback, ''); return; }
                select('AnimeLib · выберите сезон', d.map(function (a) { return {title: label(a), anime: a}; }), function (x) { episodes(x.anime, card); });
            });
        } find(q, card.name || card.title);
    }
    function init() {
        if (window.__animeLibLampa) return;
        window.__animeLibLampa = true;
        console.log('[AnimeLib] v0.1.2 initialized');
        function mount(e) {
            var active = Lampa.Activity.active() || {};
            var movie = (e && e.data && (e.data.movie || e.data.card)) ||
                (e && e.movie) || active.card || active.movie;
            if (!movie || !(movie.title || movie.name || movie.original_title || movie.original_name)) return;
            var render;
            try {
                if (e && e.object && e.object.activity) render = $(e.object.activity.render());
                else if (active.activity) render = $(active.activity.render());
            } catch (err) { console.warn('[AnimeLib] render', err); }
            if (!render || !render.length) render = $('.full-start-new,.full-start').filter(':visible').last();
            if (!render.length || render.find('.view--animelib-custom').length) return;
            var target = render.find('.full-start-new__buttons,.full-start__buttons').first();
            if (!target.length) {
                var existing = render.find('.full-start__button,.full-start-new__button,.view--torrent,.view--online_mod').first();
                if (existing.length) target = existing.parent();
            }
            if (!target.length) return;
            var button = $('<div class="full-start__button selector view--animelib-custom"><svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg><span>AnimeLib</span></div>');
            button.on('hover:enter', function () { search(movie); });
            target.append(button);
            console.log('[AnimeLib] button mounted', movie.name || movie.title);
        }
        Lampa.Listener.follow('full', function (e) {
            if (!e || (e.type !== 'complite' && e.type !== 'complete' && e.type !== 'start')) return;
            mount(e);
            setTimeout(function () { if ((Lampa.Activity.active() || {}).component === 'full') mount(e); }, 300);
        });
        if (Lampa.SettingsApi && Lampa.SettingsApi.addComponent) {
            Lampa.SettingsApi.addComponent({component: 'animelib_custom', name: 'AnimeLib v0.1.2', icon: '<svg width="44" height="44" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>'});
        }
        if ((Lampa.Activity.active() || {}).component === 'full') mount();
    }
    if (window.appready) init(); else Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') init(); });
})();
