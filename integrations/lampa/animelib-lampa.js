/* AnimeLib for Lampa — experimental 0.2.0; ES5 syntax */
(function () {
    'use strict';
    var API = 'https://api.cdnlibs.org/api';
    var SITE = 'https://animelib.org/ru/anime/';
    var TOKEN_KEY = 'animelib_custom_access_token';
    function token() {
        try { return (window.localStorage.getItem(TOKEN_KEY) || '').trim(); }
        catch (err) { return ''; }
    }
    function editToken() {
        if (!Lampa.Input || !Lampa.Input.edit) { notify('Редактор ввода недоступен'); return; }
        Lampa.Input.edit({title: 'AnimeLib Access Token', value: '', free: true, nosave: true, password: true}, function (v) {
            v = String(v || '').trim().replace(/^Bearer\s+/i, '');
            if (!v) return;
            if (/\s/.test(v)) { notify('Некорректный токен'); return; }
            try { window.localStorage.setItem(TOKEN_KEY, v); notify('Токен сохранён локально'); }
            catch (err) { notify('Не удалось сохранить токен'); }
        });
    }
    function resetToken() {
        try { window.localStorage.removeItem(TOKEN_KEY); notify('Токен удалён'); }
        catch (err) { notify('Не удалось удалить токен'); }
    }
    function headers() {
        return {'Site-Id': '5', 'Accept': 'application/json', 'Authorization': 'Bearer ' + token()};
    }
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
        if (!token()) { notify('Добавьте Access Token в настройках AnimeLib'); return; }
        $.ajax({url: API + path, dataType: 'json', timeout: 15000,
            headers: headers()})
            .done(function (r) {
                if (r && r.data != null) ok(r.data, r.meta || {});
                else notify('API: неизвестный формат JSON');
            })
            .fail(function (x, status) {
                var info = errorDetails(x, status);
                console.warn('[AnimeLib] request failed', path.split('?')[0], info);
                notify(x.status === 401 ? 'HTTP 401: проверьте токен' : x.status === 403 ? 'HTTP 403: сервер отказал в доступе' :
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
        if (!token()) { notify('Токен не задан'); return; }
        $.ajax({url: API + '/anime?limit=1', dataType: 'json', timeout: 15000,
            headers: headers()})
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
    function label(a) { return [a.rus_name || a.rus || a.name || a.eng_name || a.slug_url, a.eng_name || a.eng, a.releaseDate ? String(a.releaseDate).slice(0, 4) : a.release_year || a.year].filter(Boolean).join(' · '); }
    function episode(a, e, card) {
        request('/episodes/' + encodeURIComponent(e.id), function (d) {
            var players = Array.isArray(d.players) ? d.players : [];
            var voices = players.filter(function (p) {
                return p && p.player === 'Animelib' && p.team && p.team.name && p.video && Array.isArray(p.video.quality);
            }).map(function (p) { return {title: p.team.name, player: p}; });
            if (!voices.length) { notify('Нет доступных озвучек AnimeLib'); return; }
            select('AnimeLib · озвучка', voices, function (v) {
                var items = v.player.video.quality.filter(function (q) {
                    return q && typeof q.href === 'string' && /^https:\/\//i.test(q.href);
                }).map(function (q) { return {title: String(q.quality || '') + 'p', url: q.href}; });
                if (!items.length) { notify('API не предоставил абсолютный адрес видео. Откройте AnimeLib.'); return; }
                select('AnimeLib · качество', items, function (q) {
                    Lampa.Player.play({url: q.url, title: label(a) + ' · серия ' + e.number, card: card});
                }, function () { episode(a, e, card); });
            }, function () { episodes(a, card); });
        });
    }
    function episodes(a, card) {
        var all = [], page = 1;
        function next() {
            request('/episodes?anime_id=' + encodeURIComponent(a.slug_url || a.id) + '&limit=60&page=' + page, function (d, meta) {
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
                select('AnimeLib · выберите сезон', d.filter(function (a) { return a.slug_url || a.id; }).map(function (a) { return {title: label(a), anime: a}; }), function (x) { episodes(x.anime, card); });
            });
        } find(q, card.name || card.title);
    }
    function init() {
        if (window.__animeLibLampa) return;
        window.__animeLibLampa = true;
        console.log('[AnimeLib] v0.2.0 initialized');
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
            Lampa.SettingsApi.addComponent({component: 'animelib_custom', name: 'AnimeLib v0.2.0', icon: '<svg width="44" height="44" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>'});
        }
        if (Lampa.SettingsApi && Lampa.SettingsApi.addParam) {
            [
                {name: 'animelib_token_edit', title: 'Ввести Access Token', desc: 'Хранится локально, не в настройках синхронизации', action: editToken},
                {name: 'animelib_token_status', title: 'Проверить авторизацию', desc: 'Проверка доступа к API', action: diagnose},
                {name: 'animelib_token_reset', title: 'Удалить Access Token', desc: 'Удалить локальный токен', action: resetToken}
            ].forEach(function (p) {
                Lampa.SettingsApi.addParam({component: 'animelib_custom', param: {name: p.name, type: 'button'},
                    field: {name: p.title, description: p.desc}, onChange: p.action});
            });
        }
        if ((Lampa.Activity.active() || {}).component === 'full') mount();
    }
    if (window.appready) init(); else Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') init(); });
})();
