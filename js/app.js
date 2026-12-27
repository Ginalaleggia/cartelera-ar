(function () {
  const data = window.CARTELERA;
  const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const WEEKDAYS_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  const MONTHS = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
  ];
  const KIND = {
    cadena: "Cadena",
    comercial: "Cine comercial",
    sala: "Sala pública",
    ciclo: "Ciclo",
    cineclub: "Cineclub",
  };
  const LANG = { doblada: "Doblada", original: "Idioma original" };

  const curatedCinemas = data.cinemas.slice();
  let movieById = new Map();
  let cinemaById = new Map(curatedCinemas.map((cinema) => [cinema.id, cinema]));
  let provinceById = new Map(data.provinces.map((province) => [province.id, province]));
  let dates = [];
  let updatedAt = null;
  let hostedPack = null;
  let liveError = "";
  let phase = "loading";
  let refreshing = false;
  const synopsisBySlug = new Map();
  const refreshMs = ((data.live && data.live.refreshMinutes) || 15) * 60 * 1000;

  const state = {
    q: "",
    provinceId: "",
    localityId: "",
    cinemaId: "",
    language: "",
    format: "",
    promo: "",
    from: "",
    to: "",
    date: data.today,
    activeSuggestion: -1,
    suggestionsOpen: false,
    openMovies: new Set(),
    groupBy: "",
    openGroups: new Set(),
  };

  const els = {
    q: document.getElementById("q"),
    suggest: document.getElementById("suggest"),
    province: document.getElementById("province"),
    locality: document.getElementById("locality"),
    localityLabel: document.getElementById("locality-label"),
    language: document.getElementById("language"),
    format: document.getElementById("format"),
    promo: document.getElementById("promo"),
    from: document.getElementById("from"),
    to: document.getElementById("to"),
    timeHint: document.getElementById("time-hint"),
    results: document.getElementById("results"),
    clear: document.getElementById("clear"),
    filters: document.getElementById("filters"),
    filtersToggle: document.getElementById("filters-toggle"),
    dialog: document.getElementById("box-dialog"),
    dialogTitle: document.getElementById("box-title"),
    dialogBody: document.getElementById("box-body"),
    dialogExtra: document.getElementById("box-extra"),
    dialogClose: document.getElementById("box-close"),
  };

  function norm(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  }

  function movieTitles(movie) {
    return [movie.title, movie.originalTitle].filter(Boolean);
  }

  function movieMatches(movie, query) {
    if (!query) return true;
    if (movieTitles(movie).some((title) => norm(title).includes(query))) return true;
    const folded = filmKey(query);
    return Boolean(folded) && movieTitles(movie).some((title) => filmKey(title).includes(folded));
  }

  function originalLine(movie) {
    if (!movie.originalTitle || norm(movie.originalTitle) === norm(movie.title)) return "";
    return `<p class="original">Título original: ${esc(movie.originalTitle)}</p>`;
  }

  function ratingLabel(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const key = norm(raw).replace(/[^a-z0-9+]+/g, "");
    if (key === "g" || key === "atp" || key.includes("audienciageneral") || key.includes("todopublico")) return "G";
    if (key === "sp" || key.startsWith("spsupervision") || key.includes("supervisionparental")) return "SP";
    if (key === "r13" || key === "+13" || key === "sam13" || key.includes("mayoresde13")) return "R-13";
    if (key === "r17" || key === "+17" || key === "+16" || key === "sam16" || key === "sam18" || key.includes("mayoresde17") || key.includes("mayoresde16")) return "R-17";
    if (key === "c" || key === "c18") return "C";
    return raw;
  }

  function movieFacts(movie) {
    const bits = [];
    if (movie.minutes) bits.push(`${movie.minutes} min`);
    const rating = ratingLabel(movie.rating);
    if (rating) bits.push(rating);
    return bits.length ? `<p class="facts">${esc(bits.join(" · "))}</p>` : "";
  }

  function youtubeUrl(url) {
    const safe = httpsUrl(url);
    if (!safe) return "";
    return /^https:\/\/(www\.)?(youtube\.com\/watch\?v=|youtu\.be\/)/.test(safe) ? safe : "";
  }

  function trailerLine(movie) {
    const url = youtubeUrl(movie.trailer);
    if (!url) return "";
    const label = movie.trailerKind === "subtitulado" ? "Tráiler subtitulado" : "Tráiler";
    return `<p class="trailer"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a></p>`;
  }

  function trailerKey(value) {
    return norm(value).replace(/[^a-z0-9]+/g, " ").trim();
  }

  function applyTrailers(trailers) {
    if (!trailers) return;
    data.movies.forEach((movie) => {
      const hit = trailers[trailerKey(movie.title)] || trailers[trailerKey(movie.originalTitle)];
      if (!hit || !youtubeUrl(hit.url)) return;
      movie.trailer = hit.url;
      movie.trailerKind = hit.kind || "";
    });
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[char]));
  }

  function httpsUrl(url) {
    return typeof url === "string" && url.startsWith("https://") ? url : "";
  }

  function cinemaPoster(url) {
    const safe = httpsUrl(url);
    if (!safe) return "";
    const allowed = [
      "https://cdn.cinemark.com.ar/content/posters/",
      "https://www.atlascines.com/images/posters/",
      "https://atlascines.com/images/posters/",
      "https://www.multiplex.com.ar/images/posters/",
      "https://multiplex.com.ar/images/posters/",
      "https://adminweb.cinemadevoto.com.ar/media/posters/",
      "https://static.voyalcine.net/Uploads/",
      "https://www.cinemacenter.com.ar/img_movies/",
      "https://firebasestorage.googleapis.com/v0/b/cinexo-lastipas.appspot.com/o/Peliculas",
    ];
    return allowed.some((prefix) => safe.startsWith(prefix)) ? safe : "";
  }

  function posterImg(movie) {
    const url = cinemaPoster(movie.poster);
    if (!url) return "";
    return `<img class="poster" src="${esc(url)}" alt="Póster de ${esc(movie.title)}" width="92" height="138" loading="lazy" referrerpolicy="no-referrer">`;
  }

  function argentinaToday() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  }

  function argentinaTime(date) {
    return new Intl.DateTimeFormat("es-AR", {
      timeZone: "America/Argentina/Buenos_Aires",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }

  function datePart(iso) {
    const match = String(iso || "").match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : "";
  }

  function sessionClock(iso) {
    const match = String(iso || "").match(/T(\d{2}:\d{2})/);
    return match ? match[1] : "";
  }

  const SMALL_WORDS = new Set(["un", "una", "el", "la", "los", "las", "de", "del", "y", "a", "en", "con", "por", "al", "o"]);

  function displayTitle(raw) {
    let first = true;
    return String(raw || "").split(/(\s+)/).map((token) => {
      if (!token.trim()) return token;
      const bare = token.replace(/^[¡¿"'(]+|[)"',.:;!?]+$/g, "");
      const bareLower = bare.toLocaleLowerCase("es-AR");
      const lower = token.toLocaleLowerCase("es-AR");
      if (!first && SMALL_WORDS.has(bareLower)) return lower;
      first = false;
      if (/^[A-Z0-9]{2,4}$/.test(bare) && !/[AEIOUÁÉÍÓÚ]/.test(bare)) return token;
      return lower.replace(/(^|[-("'])(\p{L})/gu, (match, sep, letter) => sep + letter.toLocaleUpperCase("es-AR"));
    }).join("");
  }

  function movieYear(movie) {
    const titled = String(movie.title || "").match(/\((\d{4})\)\s*$/);
    if (titled) return Number(titled[1]);
    const opening = datePart(movie.openingDate);
    return opening ? Number(opening.slice(0, 4)) : null;
  }

  function showLanguage(shortName) {
    if (shortName === "CAST") return "doblada";
    if (shortName === "SUB") return "original";
    return "original";
  }

  const FORMAT_NAMES = {
    "2D": "2D",
    "3D": "3D",
    "4D": "4D",
    DBOX: "D-BOX",
    PREMIER: "Premier",
    IV: "Infinity Vision",
    IMAX: "IMAX",
  };

  function cleanFormat(format) {
    const cleaned = String(format || "").replace(/[()+]/g, " ").replace(/\s+/g, " ").trim();
    return cleaned || "2D";
  }

  function formatTokens(format) {
    return cleanFormat(format).split(/\s+/).filter(Boolean);
  }

  function formatLabel(format) {
    return formatTokens(format).map((token) => FORMAT_NAMES[token] || token).join(" · ");
  }

  function purchaseFormat(format) {
    const tokens = formatTokens(format);
    if (tokens.includes("4D")) return "4D";
    if (tokens.includes("3D")) return "3D";
    return "2D";
  }

  const PROVINCE_NAMES = {
    caba: "Ciudad Autónoma de Buenos Aires",
    ba: "Buenos Aires",
  };
  const PLACES = {
    abasto: ["caba", "Balvanera"],
    caballito: ["caba", "Caballito"],
    dot: ["caba", "Saavedra"],
    palermo: ["caba", "Palermo"],
    parquebrown: ["caba", "Villa Lugano"],
    puertomadero: ["caba", "Puerto Madero"],
    altoavellaneda: ["ba", "Avellaneda"],
    malvinasargentinas: ["ba", "Malvinas Argentinas"],
    moreno: ["ba", "Moreno"],
    moron: ["ba", "Morón"],
    quilmes: ["ba", "Quilmes"],
    sanjusto: ["ba", "San Justo"],
    soleil: ["ba", "Villa Adelina"],
    temperley: ["ba", "Temperley"],
    tortugas: ["ba", "Tortuguitas"],
    unicenter: ["ba", "Martínez"],
  };

  function localityId(name) {
    return norm(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  function mapsFromEmbed(url) {
    const match = String(url || "").match(/0x[0-9a-f]+:0x([0-9a-f]+)/i);
    if (!match) return "";
    try {
      return `https://www.google.com/maps?cid=${BigInt(`0x${match[1]}`).toString()}&hl=es`;
    } catch (error) {
      return "";
    }
  }

  function chainCinemas(theaters) {
    const curatedBySlug = new Map(
      curatedCinemas.filter((cinema) => cinema.theaterSlug).map((cinema) => [cinema.theaterSlug, cinema]),
    );
    const chain = theaters.filter((theater) => {
      const place = PLACES[theater.slug];
      return place && (place[0] === "caba" || place[0] === "ba");
    }).map((theater) => {
      const curated = curatedBySlug.get(theater.slug) || {};
      const place = PLACES[theater.slug];
      const locality = place[1];
      return {
        ...curated,
        id: curated.id || theater.slug,
        name: curated.name || (theater.slug === "moron" ? "Cinemark Morón" : `Cinemark ${theater.name}`),
        kind: curated.kind || "cadena",
        provinceId: place[0],
        localityId: localityId(locality),
        localityName: locality,
        provinceName: PROVINCE_NAMES[place[0]] || place[0],
        address: curated.address || theater.address,
        maps: curated.maps || mapsFromEmbed(theater.mapUrl),
        parking: curated.parking || "",
        prices: curated.prices || null,
        promos: curated.promos || [],
        sale: "online",
        vendor: "cinemark",
        theaterId: theater.id,
        theaterSlug: theater.slug,
      };
    });
    const extras = curatedCinemas.filter((cinema) => !cinema.theaterId && (cinema.provinceId === "caba" || cinema.provinceId === "ba")).map((cinema) => {
      const province = data.provinces.find((item) => item.id === cinema.provinceId);
      const locality = province && province.localities.find((item) => item.id === cinema.localityId);
      return {
        ...cinema,
        localityName: cinema.localityName || (locality ? locality.name : ""),
        provinceName: cinema.provinceName || (province ? province.name : ""),
      };
    });
    return chain.concat(extras);
  }

  function buildProvinces(cinemas) {
    const groups = new Map();
    cinemas.forEach((cinema) => {
      if (!groups.has(cinema.provinceId)) {
        groups.set(cinema.provinceId, {
          id: cinema.provinceId,
          name: cinema.provinceName || cinema.provinceId,
          localityLabel: cinema.provinceId === "caba" ? "Barrio" : "Localidad",
          localities: new Map(),
        });
      }
      groups.get(cinema.provinceId).localities.set(cinema.localityId, {
        id: cinema.localityId,
        name: cinema.localityName || cinema.localityId,
      });
    });
    const preferred = ["caba", "ba"];
    return [...groups.values()]
      .sort((a, b) => {
        const ai = preferred.indexOf(a.id);
        const bi = preferred.indexOf(b.id);
        if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
        return a.name.localeCompare(b.name, "es");
      })
      .map((group) => ({
        id: group.id,
        name: group.name,
        localityLabel: group.localityLabel,
        localities: [...group.localities.values()].sort((a, b) => a.name.localeCompare(b.name, "es")),
      }));
  }

  const NUMBER_WORDS = {
    cero: "0", zero: "0",
    uno: "1", one: "1",
    dos: "2", two: "2",
    tres: "3", three: "3",
    cuatro: "4", four: "4",
    cinco: "5", five: "5",
    seis: "6", six: "6",
    siete: "7", seven: "7",
    ocho: "8", eight: "8",
    nueve: "9", nine: "9",
    diez: "10", ten: "10",
    once: "11", eleven: "11",
    doce: "12", twelve: "12",
    primero: "1", primera: "1", first: "1",
    segundo: "2", segunda: "2", second: "2",
    tercero: "3", tercera: "3", third: "3",
    cuarto: "4", cuarta: "4", fourth: "4",
    quinto: "5", quinta: "5", fifth: "5",
    sexto: "6", sexta: "6", sixth: "6",
    septimo: "7", septima: "7", seventh: "7",
    octavo: "8", octava: "8", eighth: "8",
    noveno: "9", novena: "9", ninth: "9",
    decimo: "10", decima: "10", tenth: "10",
  };
  const ROMAN_NUMERALS = {
    ii: "2", iii: "3", iv: "4", vi: "6", vii: "7", viii: "8", ix: "9",
    xi: "11", xii: "12", xiii: "13", xiv: "14", xv: "15",
  };
  const LEADING_ARTICLES = new Set(["el", "la", "los", "las", "un", "una", "the"]);
  const SEQUEL_MARKERS = new Set(["parte", "part", "capitulo", "chapter", "volumen", "volume", "vol", "episodio", "episode"]);

  function filmKey(value) {
    const text = norm(value)
      .replace(/[''`´"]/g, "")
      .replace(/\b(?:la pelicula|the movie|the film)\b/g, " ");
    let tokens = text.split(/[^a-z0-9]+/).filter(Boolean);
    while (tokens.length > 1 && LEADING_ARTICLES.has(tokens[0])) tokens = tokens.slice(1);
    tokens = tokens.map((token, index) => {
      if (NUMBER_WORDS[token]) return NUMBER_WORDS[token];
      if (ROMAN_NUMERALS[token]) return ROMAN_NUMERALS[token];
      const sequelRoman = { i: "1", v: "5", x: "10" }[token];
      if (sequelRoman && (index === tokens.length - 1 || SEQUEL_MARKERS.has(tokens[index - 1]))) {
        return sequelRoman;
      }
      return token;
    });
    tokens = tokens.filter((token, index) => {
      if (!SEQUEL_MARKERS.has(token)) return true;
      return !(/^\d+$/.test(tokens[index - 1] || "") || /^\d+$/.test(tokens[index + 1] || ""));
    });
    return tokens.join("");
  }

  function filmKeys(movie) {
    return [movie && movie.title, movie && movie.originalTitle].map(filmKey).filter(Boolean);
  }

  function keysMatch(left, right) {
    if (!left || !right) return false;
    if (left === right) return true;
    if (left.length < 18 || right.length < 18) return false;
    return left.startsWith(right) || right.startsWith(left);
  }

  function filmsMatch(left, right) {
    return filmKeys(left).some((a) => filmKeys(right).some((b) => keysMatch(a, b)));
  }

  function movieScore(movie) {
    return (movie.vendors && movie.vendors.cinemark ? 8 : 0)
      + (movie.poster ? 4 : 0)
      + (movie.synopsis ? 2 : 0)
      + (movie.originalTitle ? 1 : 0)
      + (movie.director ? 1 : 0)
      + (movie.cast && movie.cast.length ? 1 : 0);
  }

  function mergeMovie(keep, drop) {
    keep.vendors = { ...(drop.vendors || {}), ...(keep.vendors || {}) };
    ["originalTitle", "director", "synopsis", "poster", "rating", "minutes", "year", "trailer", "trailerKind"].forEach((field) => {
      if (!keep[field] && drop[field]) keep[field] = drop[field];
    });
    if ((!keep.cast || !keep.cast.length) && drop.cast && drop.cast.length) keep.cast = drop.cast;
    if ((!keep.links || !keep.links.imdb) && drop.links) keep.links = drop.links;
    if (!keep.releaseDate && drop.releaseDate) keep.releaseDate = drop.releaseDate;
    if (keep.status === "estreno" && (drop.status === "cartelera" || drop.status === "preventa")) {
      keep.status = drop.status;
      if (drop.status === "cartelera") keep.releaseDate = "";
    }
  }

  function consolidateMovies(movies, showtimes) {
    const kept = [];
    movies.forEach((movie) => {
      const index = kept.findIndex((other) => filmsMatch(other, movie));
      if (index === -1) {
        kept.push(movie);
        return;
      }
      const current = kept[index];
      const keep = movieScore(movie) > movieScore(current) ? movie : current;
      const drop = keep === movie ? current : movie;
      mergeMovie(keep, drop);
      kept[index] = keep;
      showtimes.forEach((show) => {
        if (show.movieId === drop.id) show.movieId = keep.id;
      });
    });
    movies.splice(0, movies.length, ...kept);
    const today = argentinaToday();
    movies.forEach((movie) => {
      const movieShows = showtimes.filter((show) => show.movieId === movie.id);
      if (!movieShows.length || movie.status !== "estreno") return;
      if (movie.releaseDate && movie.releaseDate > today) {
        movie.status = "preventa";
        movieShows.forEach((show) => {
          show.presale = true;
        });
      } else {
        movie.status = "cartelera";
        movie.releaseDate = "";
      }
    });
  }

  function repeatedWord(value) {
    const words = norm(value).split(/[^a-z0-9]+/).filter((word) => word.length > 3);
    return words.some((word, index) => words.indexOf(word) !== index);
  }

  function padTime(value) {
    const match = String(value || "").match(/^(\d{1,2}):(\d{2})/);
    return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
  }

  function parseDayMonthYear(value) {
    const match = String(value || "").match(/(\d{2})\/(\d{2})\/(\d{4})/);
    return match ? `${match[3]}-${match[2]}-${match[1]}` : "";
  }

  function reindex() {
    cinemaById = new Map(data.cinemas.map((cinema) => [cinema.id, cinema]));
    provinceById = new Map(data.provinces.map((province) => [province.id, province]));
    movieById = new Map(data.movies.map((movie) => [movie.id, movie]));
    dates = [...new Set(data.showtimes.map((show) => show.date))].sort();
    fillProvinces();
  }

  async function cinemark(path) {
    if (hostedPack) {
      if (path === "/movies") return asList(hostedPack.movies);
      if (path === "/theaters") return asList(hostedPack.theaters);
      const show = /^\/showtimes\?theater=(.+)$/.exec(path);
      if (show) return asList(hostedPack.showtimes && hostedPack.showtimes[show[1]]);
      const slug = /^\/movies\/slug\/(.+)$/.exec(path);
      if (slug) {
        const key = decodeURIComponent(slug[1]);
        const synopses = hostedPack.synopses || {};
        return { synopsis: synopses[key] || "" };
      }
      throw new Error(path);
    }
    const response = await fetch(`${data.live.base}${path}`, { headers: { country: "AR" } });
    if (!response.ok) throw new Error(String(response.status));
    const body = await response.json();
    return body.data;
  }

  function asList(value) {
    if (value == null || value === "") return [];
    return Array.isArray(value) ? value : [value];
  }

  function cinepolisCurrent(pack, today) {
    const empty = { movies: [], showtimes: [] };
    if (!pack || !pack.weekStart || !pack.weekEnd || today > pack.weekEnd) return empty;
    const showtimes = asList(pack.showtimes).filter((show) => (
      show.date && show.date >= pack.weekStart && show.date <= pack.weekEnd && show.date >= today
    ));
    const codes = new Set(showtimes.map((show) => String(show.code)));
    return {
      movies: asList(pack.movies).filter((movie) => codes.has(String(movie.code))),
      showtimes,
    };
  }

  function cinepolisPending() {
    const today = data.today || argentinaToday();
    const ids = new Set(data.cinemas.filter((cinema) => cinema.vendor === "cinepolis").map((cinema) => cinema.id));
    return !data.showtimes.some((show) => ids.has(show.cinemaId) && show.date >= today);
  }

  function cinepolisNotice(cinema) {
    const href = httpsUrl(cinema && cinema.infoUrl) || "https://cinepolis.com/ar";
    return `<aside class="callout cinepolis-note">
      <p>No se realizó la actualización de Cinépolis para esta semana. Pronto se va a actualizar. Mientras tanto podés ingresar a la <a href="${esc(href)}" target="_blank" rel="noopener noreferrer">página de Cinépolis</a>. Pedimos disculpas por la demora. Los demás cines sí se actualizan automáticamente.</p>
    </aside>`;
  }

  function cinepolisSearchOpen() {
    if (state.cinemaId) {
      const cinema = cinemaById.get(state.cinemaId);
      return Boolean(cinema && cinema.vendor === "cinepolis");
    }
    const query = norm(state.q);
    return query.includes("cinepolis");
  }

  function applyVendor(payload, vendor, movies, showtimes) {
    const sourceMovies = asList(payload && payload.movies);
    const sourceShows = asList(payload && payload.showtimes);
    if (!sourceMovies.length && !sourceShows.length) return;
    const byKey = new Map();
    movies.forEach((movie) => {
      [movie.title, movie.originalTitle].forEach((title) => {
        const key = filmKey(title);
        if (key) byKey.set(key, movie);
      });
    });
    const today = argentinaToday();
    const cinemaIds = new Set(data.cinemas.map((cinema) => cinema.id));
    function findMovie(keys) {
      for (const key of keys) {
        if (byKey.has(key)) return byKey.get(key);
      }
      for (const key of keys) {
        if (key.length < 18) continue;
        for (const [other, movie] of byKey) {
          if (keysMatch(key, other)) return movie;
        }
      }
      return null;
    }
    function remember(movie) {
      filmKeys(movie).forEach((key) => {
        if (key && !byKey.has(key)) byKey.set(key, movie);
      });
    }
    sourceMovies.forEach((source) => {
      const release = parseDayMonthYear(source.release);
      const original = (source.originalTitle || "") && !repeatedWord(source.originalTitle)
        ? source.originalTitle
        : "";
      let movie = findMovie([filmKey(source.title), filmKey(original)].filter(Boolean));
      const profile = (data.filmProfiles || {})[source.code] || {};
      const cast = asList(source.cast).length ? asList(source.cast) : asList(profile.cast);
      if (!movie) {
        const original = (source.originalTitle || profile.originalTitle) && !repeatedWord(source.originalTitle || profile.originalTitle)
          ? (source.originalTitle || profile.originalTitle)
          : "";
        const future = release && release > today;
        movie = {
          id: `${vendor}-${source.code}`,
          title: displayTitle(source.title),
          originalTitle: original,
          vendors: { [vendor]: source.code },
          year: release ? Number(release.slice(0, 4)) : null,
          minutes: source.minutes || null,
          director: source.director || profile.director || null,
          cast,
          rating: source.rating || null,
          status: future ? "estreno" : "cartelera",
          releaseDate: future ? release : "",
          synopsis: source.synopsis || "",
          links: profile.links || {},
          poster: cinemaPoster(source.poster),
        };
        movies.push(movie);
        remember(movie);
      } else {
        movie.vendors = { ...(movie.vendors || {}), [vendor]: source.code };
        if (!movie.director && source.director) movie.director = source.director;
        if ((!movie.cast || !movie.cast.length) && cast.length) movie.cast = cast;
        if (!movie.synopsis && source.synopsis) movie.synopsis = source.synopsis;
        if (!movie.minutes && source.minutes) movie.minutes = source.minutes;
        if (!movie.rating && source.rating) movie.rating = source.rating;
        if (!movie.originalTitle && source.originalTitle && !repeatedWord(source.originalTitle)) {
          movie.originalTitle = source.originalTitle;
        }
        if ((!movie.links || !movie.links.imdb) && profile.links) movie.links = profile.links;
        if (!movie.director && profile.director) movie.director = profile.director;
        if (!movie.poster && source.poster) movie.poster = cinemaPoster(source.poster);
        remember(movie);
      }
    });
    const movieByCode = new Map();
    movies.forEach((movie) => {
      if (movie.vendors && movie.vendors[vendor]) movieByCode.set(String(movie.vendors[vendor]), movie);
    });
    sourceShows.forEach((show) => {
      const movie = movieByCode.get(String(show.code));
      const time = padTime(show.time);
      if (!movie || !time || !show.date || !cinemaIds.has(show.cinemaId)) return;
      showtimes.push({
        id: show.id,
        movieId: movie.id,
        cinemaId: show.cinemaId,
        date: show.date,
        time,
        format: cleanFormat(show.format),
        language: show.language === "doblada" ? "doblada" : "original",
        presale: show.presale === true || movie.status === "preventa",
        note: "",
        url: show.url || "",
        post: show.post || null,
      });
    });
    movies.forEach((movie) => {
      if (!String(movie.id).startsWith(`${vendor}-`)) return;
      const hasShows = showtimes.some((show) => show.movieId === movie.id);
      if (!hasShows) return;
      if (movie.releaseDate && movie.releaseDate > today) {
        movie.status = "preventa";
        showtimes.forEach((show) => {
          if (show.movieId === movie.id) show.presale = true;
        });
      } else {
        movie.status = "cartelera";
        movie.releaseDate = "";
      }
    });
  }

  async function pull() {
    const hosted = location.hostname !== "127.0.0.1";
    if (hosted) {
      const response = await fetch(`cartelera.json?t=${Date.now()}`);
      if (!response.ok) throw new Error("pack");
      hostedPack = await response.json();
    }
    const ambaPromise = hostedPack
      ? Promise.resolve(hostedPack.amba)
      : fetch("/api/amba").then((response) => (response.ok ? response.json() : null)).catch(() => null);
    const [movies, theaters] = await Promise.all([
      cinemark("/movies"),
      cinemark("/theaters"),
    ]);
    data.cinemas = chainCinemas(theaters);
    const chain = data.cinemas.filter((cinema) => cinema.theaterId);
    const grids = await Promise.all(chain.map(async (cinema) => {
      try {
        return { cinema, rows: await cinemark(`/showtimes?theater=${cinema.theaterId}`) };
      } catch (error) {
        return { cinema, rows: null };
      }
    }));
    const missingSynopsis = movies.filter((movie) => !synopsisBySlug.has(movie.slug));
    await Promise.all(missingSynopsis.map(async (movie) => {
      try {
        const detail = await cinemark(`/movies/slug/${encodeURIComponent(movie.slug)}`);
        synopsisBySlug.set(movie.slug, String(detail.synopsis || "").replace(/\r\n/g, "\n").trim());
      } catch (error) {
        /* La próxima consulta vuelve a pedir la sinopsis. */
      }
    }));

    const liveMovies = movies.map((movie) => {
      const profile = (data.filmProfiles || {})[movie.slug] || {};
      const status = movie.status === "PRESALE" ? "preventa" : movie.status === "COMING_SOON" ? "estreno" : "cartelera";
      return {
        id: movie.slug,
        title: displayTitle(movie.title),
        originalTitle: profile.originalTitle || "",
        vendors: { cinemark: movie.slug },
        year: movieYear(movie),
        minutes: movie.runTime || null,
        director: profile.director || null,
        cast: profile.cast || [],
        rating: movie.rating || null,
        status,
        releaseDate: status === "cartelera" ? "" : datePart(movie.openingDate),
        synopsis: synopsisBySlug.get(movie.slug) || "",
        links: profile.links || {},
        poster: cinemaPoster(movie.posterUrl),
      };
    });
    const byCorporate = new Map(movies.map((movie) => [String(movie.corporateId), movie]));
    const extras = new Map();
    const showtimes = [];
    const failed = [];
    grids.forEach((grid) => {
      if (!grid.rows) {
        failed.push(grid.cinema.name);
        return;
      }
      grid.rows.forEach((row) => {
        const source = byCorporate.get(String(row.corporateId));
        let movieId = source ? source.slug : "";
        if (!movieId) {
          movieId = `film-${row.corporateId}`;
          if (!extras.has(movieId)) {
            extras.set(movieId, {
              id: movieId,
              title: displayTitle(row.movieName),
              vendors: {},
              year: null,
              minutes: null,
              director: null,
              cast: [],
              rating: null,
              status: "cartelera",
              synopsis: "",
              links: {},
            });
          }
        }
        const time = sessionClock(row.sessionDateTime);
        const date = datePart(row.sessionDisplayDate);
        if (!time || !date) return;
        showtimes.push({
          id: `${row.theaterId}-${row.sessionId}`,
          movieId,
          cinemaId: grid.cinema.id,
          date,
          time,
          format: row.sessionFormat || "2D",
          language: showLanguage(row.language && row.language.shortName),
          presale: Boolean(source && source.status === "PRESALE"),
          note: (row.tags || []).map((tag) => tag && tag.label).filter(Boolean).join(" "),
        });
      });
    });
    if (!showtimes.length && failed.length === chain.length) {
      throw new Error("showtimes");
    }
    const catalog = liveMovies.concat([...extras.values()], data.archive || []);
    const vendorLabels = {
      devoto: "Cinema Devoto",
      atlas: "Atlas",
      multiplex: "Multiplex",
      showcase: "Showcase",
      cinemacenter: "Cinemacenter",
      gaumont: "Cine Gaumont",
    };
    const vendorNotes = [];
    try {
      const amba = await ambaPromise;
      if (!amba || amba.error) {
        vendorNotes.push("No se pudo leer Showcase, Atlas, Multiplex, Cinemacenter, el Gaumont ni Cinema Devoto.");
      } else {
        Object.keys(vendorLabels).forEach((vendor) => {
          if (amba.errors && amba.errors[vendor]) {
            vendorNotes.push(`${vendorLabels[vendor]} no se pudo actualizar.`);
            return;
          }
          applyVendor(amba[vendor], vendor, catalog, showtimes);
        });
      }
    } catch (error) {
      vendorNotes.push("No se pudo leer Showcase, Atlas, Multiplex, Cinemacenter, el Gaumont ni Cinema Devoto.");
    }
    try {
      const response = await fetch(`js/cinepolis.json?t=${Date.now()}`);
      const pack = response.ok ? await response.json() : null;
      applyVendor(cinepolisCurrent(pack, argentinaToday()), "cinepolis", catalog, showtimes);
    } catch (error) {
      /* Sin lectura vigente, Cinépolis queda sin funciones. */
    }
    consolidateMovies(catalog, showtimes);
    if (hostedPack) applyTrailers(hostedPack.trailers);
    data.today = argentinaToday();
    data.movies = catalog;
    data.showtimes = showtimes;
    data.provinces = buildProvinces(data.cinemas);
    data.promoLimits = [];
    reindex();
    const present = new Set(showtimes.flatMap((show) => formatTokens(show.format)));
    const formats = ["2D", "3D", "4D", "DBOX", "PREMIER", "IV", "IMAX"].filter((token) => present.has(token));
    const selected = formats.includes(state.format) ? state.format : "";
    state.format = selected;
    els.format.innerHTML = `<option value="">Cualquiera</option>${formats
      .map((format) => `<option value="${esc(format)}">${esc(FORMAT_NAMES[format] || format)}</option>`)
      .join("")}`;
    els.format.value = selected;
    const failedNote = failed.length > 3
      ? `No se pudo leer ${failed.length} cines. El resto está actualizado.`
      : failed.length
        ? `No se pudo leer ${failed.join(" y ")}. El resto está actualizado.`
        : "";
    liveError = [failedNote, ...vendorNotes].filter(Boolean).join(" ");
    updatedAt = hostedPack && hostedPack.generatedAt ? new Date(hostedPack.generatedAt) : new Date();
  }

  async function loadTrailers() {
    if (hostedPack) return;
    try {
      const response = await fetch("/api/trailers");
      if (!response.ok) return;
      applyTrailers(await response.json());
      render();
    } catch (error) {
      /* Sin trailer, la ficha y los horarios siguen disponibles. */
    }
  }

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      await pull();
      phase = "ready";
    } catch (error) {
      if (phase !== "ready") {
        phase = "failed";
        liveError = "No se pudo leer la cartelera. Volvé a abrir la página en un momento.";
      } else {
        liveError = "No se pudo actualizar. Sigue en pantalla la última cartelera que se pudo leer.";
      }
    } finally {
      refreshing = false;
    }
    render();
    if (phase === "ready") loadTrailers();
  }

  function purchaseUrl(show) {
    const cinema = cinemaById.get(show.cinemaId);
    const movie = movieById.get(show.movieId);
    const vendors = movie.vendors || {};
    if (typeof show.url === "string" && show.url.startsWith("https://")) return show.url;
    if (cinema.vendor === "cinemark" && vendors.cinemark) {
      const params = new URLSearchParams();
      params.set("date", show.date);
      params.set("format", purchaseFormat(show.format));
      params.set("language", show.language === "doblada" ? "CASTELLANO" : "SUBTITULADA");
      return `https://www.cinemark.com.ar/pelicula/${vendors.cinemark}?${params}`;
    }
    if (cinema.vendor === "cinemark" && cinema.theaterSlug) {
      return `https://www.cinemark.com.ar/cartelera/${cinema.theaterSlug}`;
    }
    if (cinema.vendor === "devoto" && vendors.devoto) {
      return "https://cinemadevoto.com.ar/programacion/";
    }
    if (cinema.vendor === "atlas") {
      return "https://www.atlascines.com/cartelera/cartelera";
    }
    if (cinema.vendor === "multiplex" && vendors.multiplex) {
      return `https://www.multiplex.com.ar/Peliculas?codPelicula=${vendors.multiplex}`;
    }
    return cinema.purchaseUrl || "";
  }

  function parts(iso) {
    const [year, month, day] = iso.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day));
  }

  function longDate(iso) {
    const date = parts(iso);
    return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} de ${MONTHS[date.getUTCMonth()]}`;
  }

  function shortDate(iso) {
    const date = parts(iso);
    return `${WEEKDAYS_SHORT[date.getUTCDay()]} ${date.getUTCDate()}`;
  }

  function dateButtonLabel(iso) {
    const date = parts(iso);
    return `<span class="date-weekday">${esc(WEEKDAYS_SHORT[date.getUTCDay()])}</span><span class="date-day">${date.getUTCDate()}</span>`;
  }

  function endOfWeek(iso) {
    const date = parts(iso);
    const untilSunday = (7 - date.getUTCDay()) % 7;
    date.setUTCDate(date.getUTCDate() + untilSunday);
    const month = String(date.getUTCMonth() + 1).padStart(2, "0");
    const day = String(date.getUTCDate()).padStart(2, "0");
    return `${date.getUTCFullYear()}-${month}-${day}`;
  }

  function presaleOnlyDay(iso) {
    if (!data.today || iso <= endOfWeek(data.today)) return false;
    const dayShows = data.showtimes.filter((show) => show.date === iso);
    return dayShows.length > 0 && dayShows.every((show) => show.presale);
  }

  function releaseLabel(iso) {
    const date = parts(iso);
    return `${date.getUTCDate()} de ${MONTHS[date.getUTCMonth()]}`;
  }

  function localityName(cinema) {
    const province = provinceById.get(cinema.provinceId);
    const locality = province.localities.find((item) => item.id === cinema.localityId);
    return locality ? locality.name : "";
  }

  function placeLine(cinema) {
    const province = provinceById.get(cinema.provinceId);
    const shortProvince = province.id === "caba" ? "CABA" : province.name;
    return `${localityName(cinema)} · ${shortProvince}`;
  }

  function rangeIsValid() {
    return !state.from || !state.to || state.from <= state.to;
  }

  function showMatches(show, { ignoreDate = false } = {}) {
    const cinema = cinemaById.get(show.cinemaId);
    const movie = movieById.get(show.movieId);
    if (!ignoreDate && show.date !== state.date) return false;
    if (state.provinceId && cinema.provinceId !== state.provinceId) return false;
    if (state.localityId && cinema.localityId !== state.localityId) return false;
    if (state.cinemaId && cinema.id !== state.cinemaId) return false;
    if (state.language && show.language !== state.language) return false;
    if (state.format && !formatTokens(show.format).includes(state.format)) return false;
    if (state.promo && !cinema.promos.some((promo) => promo.type === state.promo)) return false;
    if (rangeIsValid()) {
      if (state.from && show.time < state.from) return false;
      if (state.to && show.time > state.to) return false;
    }
    const query = norm(state.q);
    if (query) {
      const hit = movieMatches(movie, query) || norm(cinema.name).includes(query);
      if (!hit) return false;
    }
    return true;
  }

  function movieHint(movie) {
    const status = movie.status === "archivo"
      ? "No está en cartelera"
      : movie.status === "estreno"
        ? `Estreno ${releaseLabel(movie.releaseDate)}`
        : movie.status === "preventa"
          ? `Preventa · estreno ${releaseLabel(movie.releaseDate)}`
          : "En cartelera";
    return movie.originalTitle ? `${movie.originalTitle} · ${status}` : status;
  }

  function suggestions() {
    const query = norm(state.q);
    if (!query) return [];
    const movies = data.movies
      .filter((movie) => movieMatches(movie, query))
      .slice(0, 6)
      .map((movie) => ({ type: "movie", id: movie.id, label: movie.title, hint: movieHint(movie) }));
    const cinemas = data.cinemas
      .filter((cinema) => norm(cinema.name).includes(query))
      .slice(0, 4)
      .map((cinema) => ({
        type: "cinema",
        id: cinema.id,
        label: cinema.name,
        hint: `${KIND[cinema.kind]} · ${placeLine(cinema)}`,
      }));
    return [...movies, ...cinemas];
  }

  function chooseSuggestion(item) {
    if (!item) return;
    if (item.type === "cinema") {
      const cinema = cinemaById.get(item.id);
      state.cinemaId = cinema.id;
      state.provinceId = cinema.provinceId;
      state.localityId = cinema.localityId;
      state.q = "";
      els.q.value = "";
      els.province.value = state.provinceId;
      syncLocalityControl();
    } else {
      const movie = movieById.get(item.id);
      state.q = movie.title;
      state.cinemaId = "";
      els.q.value = movie.title;
    }
    state.suggestionsOpen = false;
    state.activeSuggestion = -1;
    render();
    els.q.focus();
  }

  function syncLocalityControl() {
    const province = provinceById.get(state.provinceId);
    if (!province) {
      els.locality.disabled = true;
      els.locality.innerHTML = '<option value="">Elegí una provincia</option>';
      els.localityLabel.textContent = "Barrio o localidad";
      return;
    }
    els.localityLabel.textContent = province.localityLabel;
    els.locality.disabled = false;
    const options = ['<option value="">Todas</option>']
      .concat(province.localities.map((locality) => `<option value="${esc(locality.id)}">${esc(locality.name)}</option>`))
      .join("");
    els.locality.innerHTML = options;
    els.locality.value = state.localityId;
  }

  function fillProvinces() {
    const current = state.provinceId;
    els.province.innerHTML = '<option value="">Todas</option>';
    data.provinces.forEach((province) => {
      const option = document.createElement("option");
      option.value = province.id;
      option.textContent = province.name;
      els.province.append(option);
    });
    const stillThere = [...els.province.options].some((option) => option.value === current);
    if (!stillThere) {
      state.provinceId = "";
      state.localityId = "";
      if (state.cinemaId && cinemaById.get(state.cinemaId) && cinemaById.get(state.cinemaId).provinceId) {
        state.cinemaId = "";
      }
    }
    els.province.value = state.provinceId;
    syncLocalityControl();
  }

  function profileLinks(movie) {
    const links = movie.links || {};
    const items = [
      ["IMDb", links.imdb],
      ["Rotten Tomatoes", links.rotten],
      ["Letterboxd", links.letterboxd],
    ];
    const html = items
      .map(([label, url]) => {
        const safe = httpsUrl(url);
        if (!safe) return "";
        return `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      })
      .join("");
    return html ? `<p class="links">${html}</p>` : "";
  }

  function ficha(movie) {
    const rows = [
      ["Duración", movie.minutes ? `${movie.minutes} min` : "El cine no publica la duración"],
      ["Director", movie.director || "El cine no publica el director"],
      [movie.castLabel || "Actores", movie.cast.length ? movie.cast.join(", ") : "El cine no publica el elenco"],
      ["Clasificación", ratingLabel(movie.rating) || "El cine no publica la clasificación"],
    ];
    const synopsis = movie.synopsis
      ? movie.synopsis.split(/\n+/).filter(Boolean).map((paragraph) => `<p>${esc(paragraph.trim())}</p>`).join("")
      : "";
    return `<details class="ficha">
      <summary>Ficha</summary>
      <dl>${rows.map(([term, value]) => `<div><dt>${esc(term)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>
      ${synopsis}
      ${profileLinks(movie)}
    </details>`;
  }

  function viewingCinema() {
    return Boolean(state.cinemaId);
  }

  function promoLimit(show) {
    if (show.note) return show.note;
    if (show.presale) return "Sin promociones en la preventa.";
    const rule = (data.promoLimits || []).find((item) => {
      if (item.movieId !== show.movieId) return false;
      if (item.cinemaId && item.cinemaId !== show.cinemaId) return false;
      if (item.format && item.format !== show.format) return false;
      if (item.time && item.time !== show.time) return false;
      if (item.from && show.date < item.from) return false;
      if (item.to && show.date > item.to) return false;
      return Boolean(item.note);
    });
    return rule ? rule.note : "";
  }

  function sharedPromoLimit(shows) {
    if (!shows.length) return "";
    const notes = shows.map(promoLimit);
    return notes.every((note) => note && note === notes[0]) ? notes[0] : "";
  }

  function promoIcon() {
    return `<svg class="promo-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M2.1 5.4A1.6 1.6 0 0 1 3.7 3.8h4.7c.3 0 .6.1.8.3l4.6 4.6a1.6 1.6 0 0 1 0 2.3l-3.1 3.1a1.6 1.6 0 0 1-2.3 0L3.8 9.5a1.1 1.1 0 0 1-.3-.8V5.4Zm2.8.2a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/></svg>`;
  }

  function promoKicker() {
    return `<span class="promo-kicker">${promoIcon()}Promociones</span>`;
  }

  function cinemaPromoBox(cinema, shows) {
    const promoLines = (cinema.promos || [])
      .map((promo) => `<p class="promo">${esc(promo.label)}</p>`)
      .join("");
    const sharedLimit = sharedPromoLimit(shows);
    const limitLine = sharedLimit ? `<p class="promo-limit">${esc(sharedLimit)}</p>` : "";
    return {
      html: promoLines || limitLine ? `<div class="group-promos">${promoKicker()}${promoLines}${limitLine}</div>` : "",
      sharedLimit,
    };
  }

  function showRow(show, {
    omitCinemaPromos = false,
    omitLimit = false,
    omitCinema = false,
    omitFormat = false,
    omitLanguage = false,
  } = {}) {
    const cinema = cinemaById.get(show.cinemaId);
    const promos = omitCinemaPromos
      ? ""
      : cinema.promos.map((promo) => `<span class="promo">${esc(promo.label)}</span>`).join("");
    const limit = omitLimit ? "" : promoLimit(show);
    const limitHtml = limit ? `<span class="promo-limit">${esc(limit)}</span>` : "";
    const presale = show.presale ? '<span class="stamp">Preventa</span>' : "";
    const cinemaLine = omitCinema
      ? ""
      : `<strong>${esc(cinema.name)}</strong><span>${esc(placeLine(cinema))}</span>`;
    const formatText = omitFormat ? "" : formatLabel(show.format);
    const languageText = omitLanguage ? "" : (LANG[show.language] || show.language);
    const formatLine = [formatText, languageText].filter(Boolean).join(" · ");
    const promoBits = `${promos}${limitHtml}`;
    const promoBlock = promoBits ? `<span class="show-promos">${promoKicker()}${promoBits}</span>` : "";
    const body = `<span class="show-time">${esc(show.time)}</span>
      <span class="show-meta">
        ${cinemaLine}
        ${formatLine ? `<span class="show-format">${esc(formatLine)}</span>` : ""}
        ${presale}${promoBlock}
      </span>`;
    if (show.post && typeof show.post.action === "string" && show.post.action.startsWith("https://")) {
      const fields = show.post.fields || {};
      const inputs = Object.keys(fields)
        .map((key) => `<input type="hidden" name="${esc(key)}" value="${esc(fields[key])}">`)
        .join("");
      return `<form class="show-form" method="post" action="${esc(show.post.action)}" target="_blank">
        ${inputs}
        <button class="show" type="submit">${body}<span class="show-action">Comprar</span></button>
      </form>`;
    }
    if (cinema.sale === "online") {
      const url = httpsUrl(purchaseUrl(show));
      return `<a class="show" href="${esc(url)}" target="_blank" rel="noopener noreferrer">
        ${body}<span class="show-action">Comprar</span>
      </a>`;
    }
    return `<button class="show box" type="button" data-box="${esc(show.id)}">
      ${body}<span class="show-action">Boletería</span>
    </button>`;
  }

  function showsLabel(count, open) {
    if (open) return "Minimizar horarios";
    return count === 1 ? "Desplegar 1 horario" : `Desplegar ${count} horarios`;
  }

  function groupOptions() {
    if (state.format) return [];
    const options = [
      ["", "Horario"],
    ];
    if (!state.cinemaId) options.push(["cinema", "Cine"]);
    options.push(["format", "Formato"], ["language", "Idioma"]);
    return options;
  }

  function canGroupShows() {
    return groupOptions().length > 0;
  }

  function activeGroupBy() {
    if (!canGroupShows()) return "";
    if (state.groupBy === "cinema" && state.cinemaId) return "";
    return state.groupBy;
  }

  function sortShows(shows) {
    return shows.slice().sort((a, b) => a.time.localeCompare(b.time) || a.format.localeCompare(b.format));
  }

  function formatGroupRank(format) {
    const tokens = formatTokens(format);
    if (tokens.includes("2D") && tokens.length === 1) return 10;
    if (tokens.includes("2D") && !tokens.includes("3D") && !tokens.includes("4D")) return 20;
    if (tokens.includes("3D") && tokens.length === 1) return 30;
    if (tokens.includes("3D") && !tokens.includes("4D")) return 40;
    if (tokens.includes("4D")) return 50;
    if (tokens.includes("IMAX")) return 60;
    return 70;
  }

  function groupedShows(shows) {
    const ordered = sortShows(shows);
    const groupBy = activeGroupBy();
    if (!groupBy) return [{ key: "", label: "", hint: "", shows: ordered }];
    const groups = new Map();
    ordered.forEach((show) => {
      const cinema = cinemaById.get(show.cinemaId);
      let key = "";
      let label = "";
      let hint = "";
      if (groupBy === "cinema") {
        key = cinema.id;
        label = cinema.name;
        hint = placeLine(cinema);
      } else if (groupBy === "format") {
        key = formatLabel(show.format);
        label = key;
      } else {
        key = show.language;
        label = LANG[show.language] || show.language;
      }
      if (!groups.has(key)) groups.set(key, { key, label, hint, format: show.format, shows: [] });
      groups.get(key).shows.push(show);
    });
    return [...groups.values()].sort((a, b) => {
      if (groupBy === "format") {
        const byRank = formatGroupRank(a.format) - formatGroupRank(b.format);
        if (byRank !== 0) return byRank;
      }
      if (groupBy === "language") {
        const order = { doblada: 0, original: 1 };
        const byLang = (order[a.key] ?? 9) - (order[b.key] ?? 9);
        if (byLang !== 0) return byLang;
      }
      return a.label.localeCompare(b.label, "es");
    });
  }

  function groupBar() {
    const options = groupOptions();
    if (!options.length) return "";
    const active = activeGroupBy();
    return `<div class="group-bar" role="group" aria-label="Agrupar horarios">
      <span>Agrupar</span>
      ${options.map(([value, label]) => {
        const pressed = active === value ? "true" : "false";
        return `<button type="button" data-group="${esc(value)}" aria-pressed="${pressed}">${esc(label)}</button>`;
      }).join("")}
    </div>`;
  }

  function groupFoldId(movieId, groupBy, groupKey) {
    return `${movieId}::${groupBy}::${groupKey}`;
  }

  function showsMarkup(movieId, shows, sharedLimit) {
    const groupBy = activeGroupBy();
    return groupedShows(shows).map((group) => {
      const cinemaGroup = groupBy === "cinema" ? cinemaById.get(group.key) : null;
      const promoBox = cinemaGroup ? cinemaPromoBox(cinemaGroup, group.shows) : { html: "", sharedLimit: "" };
      const rows = group.shows.map((show) => showRow(show, {
        omitCinemaPromos: viewingCinema() || groupBy === "cinema",
        omitLimit: Boolean(sharedLimit) || Boolean(promoBox.sharedLimit),
        omitCinema: groupBy === "cinema",
        omitFormat: groupBy === "format",
        omitLanguage: groupBy === "language",
      })).join("");
      if (!groupBy) return rows;
      const foldId = groupFoldId(movieId, groupBy, group.key);
      const open = state.openGroups.has(foldId);
      const hint = group.hint ? `<span>${esc(group.hint)}</span>` : "";
      const action = open ? "Minimizar" : "Expandir";
      return `<section class="show-group${open ? "" : " collapsed"}">
        <h4>
          <button type="button" class="group-toggle" data-group-toggle="${esc(foldId)}" aria-expanded="${open ? "true" : "false"}" aria-label="${esc(`${action} ${group.label}`)}">
            <span class="group-arrow" aria-hidden="true">${open ? "▾" : "▴"}</span>
            <span class="group-name">${esc(group.label)}</span>
            ${hint}
          </button>
        </h4>
        ${promoBox.html}
        <div class="shows">${rows}</div>
      </section>`;
    }).join("");
  }

  function movieCard(movie, shows, collapsible) {
    const year = movie.year ? `<span class="year">${movie.year}</span>` : "";
    const release = movie.releaseDate ? `<p class="release">Estreno ${esc(releaseLabel(movie.releaseDate))}</p>` : "";
    const ordered = sortShows(shows);
    const sharedLimit = viewingCinema() ? sharedPromoLimit(ordered) : "";
    const limitLine = sharedLimit ? `<div class="movie-promos">${promoKicker()}<p class="promo-limit">${esc(sharedLimit)}</p></div>` : "";
    const list = showsMarkup(movie.id, ordered, sharedLimit);
    const tools = groupBar();
    const body = `${tools}<div class="shows${activeGroupBy() ? " grouped" : ""}">${list}</div>`;
    const open = state.openMovies.has(movie.id);
    const schedule = collapsible
      ? `<details class="shows-fold" data-movie="${esc(movie.id)}"${open ? " open" : ""}>
          <summary>${esc(showsLabel(ordered.length, open))}</summary>
          ${body}
        </details>`
      : body;
    return `<article class="movie" id="movie-${esc(movie.id)}">
      <header>
        ${posterImg(movie)}
        <div>
          <h3>${esc(movie.title)} ${year}</h3>
          ${movieFacts(movie)}
          ${originalLine(movie)}
          ${trailerLine(movie)}
          ${release}
          ${limitLine}
        </div>
      </header>
      ${ficha(movie)}
      ${schedule}
    </article>`;
  }

  function looseCard(movie, message) {
    const year = movie.year ? `<span class="year">${movie.year}</span>` : "";
    const release = movie.releaseDate ? `<p class="release">Estreno ${esc(releaseLabel(movie.releaseDate))}</p>` : "";
    return `<article class="movie quiet" id="movie-${esc(movie.id)}">
      <header>
        ${posterImg(movie)}
        <div>
          <h3>${esc(movie.title)} ${year}</h3>
          ${movieFacts(movie)}
          ${originalLine(movie)}
          ${trailerLine(movie)}
          ${release}
          <p class="status">${esc(message)}</p>
        </div>
      </header>
      ${ficha(movie)}
    </article>`;
  }

  function fold(title, body) {
    if (!body) return "";
    return `<details class="fold"><summary>${esc(title)}</summary><div class="fold-body">${body}</div></details>`;
  }

  function priceTable(cinema) {
    const prices = cinema.prices;
    if (!prices || !prices.rows || !prices.rows.length) return "";
    const head = prices.headers.map((header) => `<th>${esc(header)}</th>`).join("");
    const body = prices.rows
      .map((row) => `<tr>${row.map((cell) => `<td>${esc(cell || "—")}</td>`).join("")}</tr>`)
      .join("");
    const note = prices.note ? `<p class="price-note">${esc(prices.note)}</p>` : "";
    return `<table>
      <thead><tr>${head}</tr></thead>
      <tbody>${body}</tbody>
    </table>
    ${note}`;
  }

  function cinemaSheet() {
    if (!state.cinemaId) return "";
    const cinema = cinemaById.get(state.cinemaId);
    const promoItems = cinema.promos.length
      ? `<ul>${cinema.promos.map((promo) => `<li>${esc(promo.label)}</li>`).join("")}</ul>`
      : "<p>Sin promo cargada para esta sala.</p>";
    const sale = cinema.sale === "online"
      ? "Cada función abre esa película en el sitio del cine, con el día elegido cuando el sitio lo permite."
      : cinema.boxNote;
    const liveNote = cinema.manual
      ? `<p>Esta sala no publica una grilla que se pueda actualizar sola.${cinema.prices ? " La dirección y los precios siguen en la ficha." : ""}</p>`
      : cinema.vendor === "cinepolis" && cinepolisPending()
        ? cinepolisNotice(cinema)
        : "";
    const maps = httpsUrl(cinema.maps);
    const mapAnchor = maps
      ? `<a href="${esc(maps)}" target="_blank" rel="noopener noreferrer">Ver en el mapa</a>`
      : "";
    return `<section class="cinema-sheet">
      <p class="kind">${esc(KIND[cinema.kind])}</p>
      <h2>${esc(cinema.name)}</h2>
      <p>${esc(placeLine(cinema))}</p>
      <p class="where"><span>${esc(cinema.address)}</span>${mapAnchor}</p>
      <div class="folds">
        ${fold("Estacionamiento", cinema.parking ? `<p>${esc(cinema.parking)}</p>` : "")}
        ${fold("Promociones", promoItems)}
        ${fold("Precios", priceTable(cinema))}
      </div>
      ${liveNote}
      <p>${esc(sale)}</p>
      <button type="button" data-clear-cinema>Ver todos los cines</button>
    </section>`;
  }

  function upcomingMovies() {
    const query = norm(state.q);
    return data.movies.filter((movie) => {
      if (movie.status !== "estreno") return false;
      if (state.cinemaId) return false;
      if (query && !movieMatches(movie, query)) return false;
      return true;
    });
  }

  function archiveMovies() {
    const query = norm(state.q);
    if (!query || state.cinemaId) return [];
    return data.movies.filter((movie) => movie.status === "archivo" && movieMatches(movie, query));
  }

  function renderSuggestions() {
    const items = state.suggestionsOpen ? suggestions() : [];
    state.activeSuggestion = Math.min(state.activeSuggestion, items.length - 1);
    if (!items.length) {
      els.suggest.hidden = true;
      els.suggest.innerHTML = "";
      els.q.setAttribute("aria-expanded", "false");
      return;
    }
    els.suggest.hidden = false;
    els.q.setAttribute("aria-expanded", "true");
    els.suggest.innerHTML = items
      .map((item, index) => {
        const selected = index === state.activeSuggestion ? ' aria-selected="true"' : "";
        return `<li role="option"${selected} data-type="${esc(item.type)}" data-id="${esc(item.id)}" id="sug-${index}">
          <span>${esc(item.label)}</span><small>${esc(item.hint)}</small>
        </li>`;
      })
      .join("");
    if (state.activeSuggestion >= 0) {
      els.q.setAttribute("aria-activedescendant", `sug-${state.activeSuggestion}`);
    } else {
      els.q.removeAttribute("aria-activedescendant");
    }
  }

  function activeFilterCount() {
    return [state.q, state.provinceId, state.localityId, state.cinemaId, state.language, state.format, state.promo, state.from, state.to]
      .filter(Boolean).length;
  }

  function syncFiltersToggle() {
    if (!els.filtersToggle) return;
    const count = activeFilterCount();
    els.filtersToggle.textContent = count ? `Filtros · ${count}` : "Filtros";
  }

  function render() {
    syncFiltersToggle();
    if (phase !== "ready") {
      if (phase === "failed") {
        els.results.removeAttribute("aria-busy");
        els.results.innerHTML = `<p class="empty">${esc(liveError)}</p>`;
      } else {
        els.results.setAttribute("aria-busy", "true");
        els.results.innerHTML = `<p class="empty loading"><span class="spinner" aria-hidden="true"></span><span>Consultando la cartelera de CABA y el Gran Buenos Aires…</span></p>`;
      }
      return;
    }
    els.results.removeAttribute("aria-busy");
    if (!dates.includes(state.date)) {
      state.date = dates.includes(data.today) ? data.today : (dates[0] || data.today);
    }
    const valid = rangeIsValid();
    els.timeHint.textContent = valid
      ? "Completá solo uno para ver funciones antes o después de esa hora."
      : "La hora desde tiene que ser anterior a la hora hasta.";
    els.timeHint.classList.toggle("warn", !valid);

    const shows = valid ? data.showtimes.filter((show) => showMatches(show)) : [];
    const grouped = new Map();
    shows.forEach((show) => {
      if (!grouped.has(show.movieId)) grouped.set(show.movieId, []);
      grouped.get(show.movieId).push(show);
    });
    const earliest = (shows) => shows.reduce((min, show) => (show.time < min ? show.time : min), shows[0].time);
    const cards = [...grouped.entries()].sort((a, b) => {
      const byTime = earliest(a[1]).localeCompare(earliest(b[1]));
      if (byTime !== 0) return byTime;
      return (movieById.get(a[0]).title || "").localeCompare(movieById.get(b[0]).title || "", "es");
    });

    const countLabel = shows.length === 1 ? "1 función" : `${shows.length} funciones`;
    const dateButtons = dates
      .map((iso) => {
        const presale = presaleOnlyDay(iso);
        const current = iso === state.date ? ' aria-current="date"' : "";
        return `<button type="button" data-date="${iso}" aria-label="${esc(shortDate(iso))}"${current}>${dateButtonLabel(iso)}${presale ? "<small>Preventa</small>" : ""}</button>`;
      })
      .join("");

    const cinema = state.cinemaId ? cinemaById.get(state.cinemaId) : null;
    const cinepolisBlank = cinepolisSearchOpen() && cinepolisPending();
    const emptyCopy = !valid
      ? "Ajustá el rango horario para ver funciones."
      : cinema && cinema.manual
        ? "Esta sala no publica una grilla automática."
        : cinepolisBlank
          ? "Cinépolis todavía no tiene funciones de esta semana."
          : "Ninguna función coincide con estos filtros.";
    const dayCards = cards.length
      ? cards.map(([movieId, movieShows]) => movieCard(movieById.get(movieId), movieShows, cards.length > 1)).join("")
      : `<p class="empty">${esc(emptyCopy)}</p>`;
    const cinepolisBlock = !state.cinemaId && cinepolisBlank ? cinepolisNotice(null) : "";

    const otherPresale = data.showtimes.filter((show) => presaleOnlyDay(show.date) && show.date !== state.date && showMatches(show, { ignoreDate: true }));
    const presaleDates = [...new Set(otherPresale.map((show) => show.date))].sort();
    const presaleTitles = [...new Set(otherPresale.map((show) => movieById.get(show.movieId).title))];
    const presaleWhen = presaleDates.length > 1
      ? `del ${longDate(presaleDates[0])} al ${longDate(presaleDates[presaleDates.length - 1])}`
      : presaleDates.length === 1
        ? `para el ${longDate(presaleDates[0])}`
        : "";
    const presaleBlock = presaleWhen
      ? `<aside class="callout">
          <p><strong>Preventa abierta</strong> ${esc(presaleWhen)}: ${esc(presaleTitles.join(" · "))}</p>
          <button type="button" data-jump-date="${presaleDates[0]}">Ver esas funciones</button>
        </aside>`
      : "";

    const upcoming = upcomingMovies();
    const upcomingBlock = upcoming.length
      ? `<section class="stack"><h2>Próximos estrenos</h2>${upcoming
        .map((movie) => looseCard(movie, "Fecha anunciada. Todavía no hay funciones a la venta en estos cines."))
        .join("")}</section>`
      : "";

    const archive = archiveMovies();
    const archiveBlock = archive.length
      ? `<section class="stack"><h2>Fuera de cartelera</h2>${archive
        .map((movie) => looseCard(movie, "No hay funciones en estos cines. La ficha sigue disponible."))
        .join("")}</section>`
      : "";

    els.results.innerHTML = `${cinemaSheet()}
      ${cinepolisBlock}
      <div class="daybar">
        <div class="dates" role="group" aria-label="Día">${dateButtons}</div>
        <p class="count">${esc(`${countLabel} · ${longDate(state.date)}${updatedAt ? ` · actualizado a las ${argentinaTime(updatedAt)}` : ""}${liveError ? ` · ${liveError}` : ""}`)}</p>
      </div>
      <div class="day-list">${dayCards}</div>
      ${presaleBlock}
      ${upcomingBlock}
      ${archiveBlock}`;

    els.results.querySelectorAll("img.poster").forEach((img) => {
      img.addEventListener("error", () => img.remove());
    });

    els.results.querySelectorAll("details.shows-fold").forEach((fold) => {
      fold.addEventListener("toggle", () => {
        const summary = fold.querySelector("summary");
        const count = fold.querySelectorAll(".show").length;
        if (fold.open) state.openMovies.add(fold.dataset.movie);
        else state.openMovies.delete(fold.dataset.movie);
        if (summary) summary.textContent = showsLabel(count, fold.open);
      });
    });

    renderSuggestions();
  }

  function openBox(showId) {
    const show = data.showtimes.find((item) => item.id === showId);
    const cinema = cinemaById.get(show.cinemaId);
    const movie = movieById.get(show.movieId);
    els.dialogTitle.textContent = cinema.name;
    els.dialogBody.textContent = cinema.boxNote;
    const limit = promoLimit(show);
    const detail = `${movie.title} · ${longDate(show.date)} · ${show.time} · ${show.format} · ${LANG[show.language]}`;
    els.dialogExtra.textContent = limit ? `${detail} ${limit}` : detail;
    const oldLink = els.dialog.querySelector("a");
    if (oldLink) oldLink.remove();
    const info = httpsUrl(cinema.infoUrl);
    if (info) {
      const link = document.createElement("a");
      link.href = info;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Sitio del establecimiento";
      els.dialogExtra.after(link);
    }
    els.dialog.showModal();
  }

  els.q.addEventListener("input", () => {
    state.q = els.q.value;
    state.cinemaId = "";
    state.suggestionsOpen = norm(state.q).length > 0;
    state.activeSuggestion = -1;
    render();
  });

  els.q.addEventListener("focus", () => {
    state.suggestionsOpen = norm(state.q).length > 0;
    renderSuggestions();
  });

  els.q.addEventListener("keydown", (event) => {
    const items = suggestions();
    if (event.key === "ArrowDown" && items.length) {
      event.preventDefault();
      state.suggestionsOpen = true;
      state.activeSuggestion = (state.activeSuggestion + 1) % items.length;
      renderSuggestions();
    } else if (event.key === "ArrowUp" && items.length) {
      event.preventDefault();
      state.suggestionsOpen = true;
      state.activeSuggestion = (state.activeSuggestion - 1 + items.length) % items.length;
      renderSuggestions();
    } else if (event.key === "Enter" && state.suggestionsOpen && state.activeSuggestion >= 0) {
      event.preventDefault();
      chooseSuggestion(items[state.activeSuggestion]);
    } else if (event.key === "Escape") {
      state.suggestionsOpen = false;
      renderSuggestions();
    }
  });

  els.suggest.addEventListener("mousedown", (event) => {
    const option = event.target.closest("[data-id]");
    if (!option) return;
    event.preventDefault();
    chooseSuggestion({ type: option.dataset.type, id: option.dataset.id });
  });

  document.addEventListener("click", (event) => {
    if (event.target === els.q || els.suggest.contains(event.target)) return;
    if (!state.suggestionsOpen) return;
    state.suggestionsOpen = false;
    renderSuggestions();
  });

  els.province.addEventListener("change", () => {
    state.provinceId = els.province.value;
    state.localityId = "";
    if (state.cinemaId && cinemaById.get(state.cinemaId).provinceId !== state.provinceId) {
      state.cinemaId = "";
    }
    syncLocalityControl();
    render();
  });

  els.locality.addEventListener("change", () => {
    state.localityId = els.locality.value;
    if (state.cinemaId && cinemaById.get(state.cinemaId).localityId !== state.localityId && state.localityId) {
      state.cinemaId = "";
    }
    render();
  });

  function bindSelect(element, key) {
    element.addEventListener("change", () => {
      state[key] = element.value;
      render();
    });
  }
  bindSelect(els.language, "language");
  bindSelect(els.format, "format");
  bindSelect(els.promo, "promo");

  function bindTime(element, key) {
    element.addEventListener("input", () => {
      state[key] = element.value;
      render();
    });
  }
  bindTime(els.from, "from");
  bindTime(els.to, "to");

  els.clear.addEventListener("click", () => {
    state.q = "";
    state.provinceId = "";
    state.localityId = "";
    state.cinemaId = "";
    state.language = "";
    state.format = "";
    state.promo = "";
    state.from = "";
    state.to = "";
    state.date = data.today;
    state.suggestionsOpen = false;
    els.q.value = "";
    els.province.value = "";
    els.language.value = "";
    els.format.value = "";
    els.promo.value = "";
    els.from.value = "";
    els.to.value = "";
    syncLocalityControl();
    render();
  });

  els.results.addEventListener("click", (event) => {
    const dateButton = event.target.closest("[data-date]");
    if (dateButton) {
      state.date = dateButton.dataset.date;
      render();
      return;
    }
    const jump = event.target.closest("[data-jump-date]");
    if (jump) {
      state.date = jump.dataset.jumpDate;
      render();
      return;
    }
    const groupButton = event.target.closest("[data-group]");
    if (groupButton) {
      state.groupBy = groupButton.dataset.group || "";
      render();
      return;
    }
    const groupToggle = event.target.closest("[data-group-toggle]");
    if (groupToggle) {
      const foldId = groupToggle.dataset.groupToggle;
      const section = groupToggle.closest(".show-group");
      const open = groupToggle.getAttribute("aria-expanded") === "true";
      const label = groupToggle.querySelector(".group-name");
      const name = label ? label.textContent : "";
      if (open) state.openGroups.delete(foldId);
      else state.openGroups.add(foldId);
      groupToggle.setAttribute("aria-expanded", open ? "false" : "true");
      groupToggle.setAttribute("aria-label", `${open ? "Expandir" : "Minimizar"} ${name}`);
      const arrow = groupToggle.querySelector(".group-arrow");
      if (arrow) arrow.textContent = open ? "▴" : "▾";
      if (section) section.classList.toggle("collapsed", open);
      return;
    }
    const box = event.target.closest("[data-box]");
    if (box) openBox(box.dataset.box);
    if (event.target.closest("[data-clear-cinema]")) {
      state.cinemaId = "";
      render();
    }
  });

  els.dialogClose.addEventListener("click", () => els.dialog.close());

  const themeToggle = document.getElementById("theme-toggle");
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  function currentTheme() {
    return document.documentElement.dataset.theme === "light" ? "light" : "night";
  }

  function applyTheme(theme) {
    const next = theme === "light" ? "light" : "night";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("cartelera-theme", next); } catch (error) {}
    if (themeMeta) themeMeta.setAttribute("content", next === "light" ? "#efe6d6" : "#070b14");
    if (!themeToggle) return;
    const night = next === "night";
    themeToggle.setAttribute("aria-pressed", night ? "true" : "false");
    themeToggle.textContent = night ? "Modo claro" : "Modo noche";
    themeToggle.setAttribute("aria-label", night ? "Cambiar a modo claro" : "Cambiar a modo noche");
  }

  applyTheme(currentTheme());
  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      applyTheme(currentTheme() === "night" ? "light" : "night");
    });
  }

  document.getElementById("search-form").addEventListener("submit", (event) => event.preventDefault());
  document.getElementById("filters").addEventListener("submit", (event) => event.preventDefault());
  if (els.filtersToggle) {
    els.filtersToggle.addEventListener("click", () => {
      const open = els.filters.classList.toggle("open");
      els.filtersToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  fillProvinces();
  syncLocalityControl();
  render();
  refresh();
  setInterval(refresh, refreshMs);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !updatedAt) return;
    if (Date.now() - updatedAt.getTime() >= refreshMs) refresh();
  });
})();
