# Sirve la cartelera en http://127.0.0.1:8765/ y arma las grillas que el
# navegador no puede leer solo: Cinema Devoto, Atlas, Multiplex, Showcase,
# Cinemacenter Florencio Varela y Cine Gaumont.
$prefix = "http://127.0.0.1:8765/"
$root = $PSScriptRoot
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
[System.Net.ServicePointManager]::DefaultConnectionLimit = 16
Add-Type -AssemblyName System.Net.Http
$handler = New-Object System.Net.Http.HttpClientHandler
$handler.UseCookies = $false
$script:http = New-Object System.Net.Http.HttpClient($handler)
$script:http.Timeout = [TimeSpan]::FromSeconds(30)
[void]$script:http.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
[void]$script:http.DefaultRequestHeaders.TryAddWithoutValidation("Accept", "text/html,application/json;q=0.9,*/*;q=0.8")
[void]$script:http.DefaultRequestHeaders.TryAddWithoutValidation("Accept-Language", "es-AR,es;q=0.9")
$ambaCache = @{ At = [datetime]::MinValue; Json = "" }
$trailerCache = @{ At = [datetime]::MinValue; Json = "" }

function Get-ArgentinaToday {
  $tz = [TimeZoneInfo]::FindSystemTimeZoneById("Argentina Standard Time")
  return [TimeZoneInfo]::ConvertTimeFromUtc([DateTime]::UtcNow, $tz).Date
}

function Unwrap($value) {
  $list = @($value)
  if ($list.Count -eq 1 -and $list[0] -is [System.Array]) { return @($list[0]) }
  return $list
}

function Convert-JsonSafe([string]$text) {
  if (-not $text) { return $null }
  try { return ($text | ConvertFrom-Json) } catch { return $null }
}

function Get-ManyTexts([string[]]$urls) {
  $map = @{}
  $list = @($urls | Where-Object { $_ })
  if ($list.Count -eq 0) { return $map }
  $width = 8
  for ($offset = 0; $offset -lt $list.Count; $offset += $width) {
    $slice = @($list | Select-Object -Skip $offset -First $width)
    $tasks = New-Object System.Collections.Generic.List[object]
    foreach ($url in $slice) {
      $request = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, $url)
      $origin = ([uri]$url).GetLeftPart([System.UriPartial]::Authority)
      if ($url -notmatch 'youtube\.com') {
        [void]$request.Headers.TryAddWithoutValidation("Referer", "$origin/")
        [void]$request.Headers.TryAddWithoutValidation("X-Requested-With", "XMLHttpRequest")
      }
      if ($url -match 'cinemark\.com\.ar') { [void]$request.Headers.TryAddWithoutValidation("country", "AR") }
      if ($url -match 'youtube\.com') { [void]$request.Headers.TryAddWithoutValidation("Cookie", "CONSENT=YES+1") }
      [void]$tasks.Add($script:http.SendAsync($request))
    }
    $taskArray = $tasks.ToArray()
    try { [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]$taskArray) } catch {}
    for ($j = 0; $j -lt $slice.Count; $j++) {
      $task = $taskArray[$j]
      if ($task.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) {
        $response = $task.Result
        if ($response.IsSuccessStatusCode) {
          $map[$slice[$j]] = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        } else {
          Write-Host "fallo $($slice[$j]) $([int]$response.StatusCode)"
        }
      } else {
        $why = if ($task.Exception) { $task.Exception.GetBaseException().Message } else { [string]$task.Status }
        Write-Host "fallo $($slice[$j]) $why"
      }
    }
  }
  foreach ($url in @($list | Where-Object { $_ -match 'youtube\.com' -and -not $map.ContainsKey($_) })) {
    Start-Sleep -Milliseconds 200
    try {
      $request = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, $url)
      [void]$request.Headers.TryAddWithoutValidation("Cookie", "CONSENT=YES+1")
      $response = $script:http.SendAsync($request).GetAwaiter().GetResult()
      if ($response.IsSuccessStatusCode) {
        $map[$url] = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      } else {
        Write-Host "reintento $($url) $([int]$response.StatusCode)"
      }
    } catch {
      Write-Host "reintento $($url) $($_.Exception.Message)"
    }
  }
  return $map
}

function Convert-ScreenFormat([string]$desc) {
  $text = [string]$desc
  $language = "original"
  if ($text -match '(?i)doblad|castellano|(^|\s)CAST($|\s)') { $language = "doblada" }
  $tokens = New-Object System.Collections.Generic.List[string]
  foreach ($token in @("4D", "3D", "2D", "IMAX", "DBOX")) {
    if ($text -match $token) { [void]$tokens.Add($token) }
  }
  if ($tokens.Count -eq 0) { [void]$tokens.Add("2D") }
  return @{ format = ($tokens -join " "); language = $language }
}

function Split-BillTitle([string]$raw) {
  $text = [System.Net.WebUtility]::HtmlDecode(([string]$raw).Trim())
  if ($text -match '^(.*?)\s+-\s+((?:4D|3D|2D|IMAX)(?:\s+\S+)?)\s*$') {
    $screen = Convert-ScreenFormat $Matches[2]
    return @{ title = $Matches[1].Trim(); format = $screen.format; language = $screen.language }
  }
  return @{ title = $text; format = "2D"; language = "original" }
}

function Read-Astro($node) {
  if ($null -eq $node) { return $null }
  if ($node -is [System.Management.Automation.PSCustomObject]) {
    $map = @{}
    foreach ($prop in $node.PSObject.Properties) { $map[$prop.Name] = Read-Astro $prop.Value }
    return $map
  }
  if ($node -is [System.Array] -and $node.Count -eq 2 -and ($node[0] -eq 0 -or $node[0] -eq 1)) {
    if ([int]$node[0] -eq 0) {
      $inner = $node[1]
      if ($inner -is [System.Management.Automation.PSCustomObject] -or $inner -is [System.Array]) { return (Read-Astro $inner) }
      return $inner
    }
    $list = New-Object System.Collections.Generic.List[object]
    if ($null -ne $node[1]) {
      foreach ($child in @($node[1])) { [void]$list.Add((Read-Astro $child)) }
    }
    return $list
  }
  return $node
}

function Get-Devoto {
  $base = "https://cinemadevoto.com.ar"
  $today = Get-ArgentinaToday
  $from = $today.AddDays(-1)
  $to = $today.AddDays(35)
  $page = $script:http.GetStringAsync("$base/").GetAwaiter().GetResult()
  $skip = @("cumples", "precios", "programacion", "promociones")
  $slugs = @([regex]::Matches($page, 'href="/([a-z0-9-]+)/?"') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $skip -notcontains $_ } | Sort-Object -Unique)
  if ($slugs.Count -eq 0) { throw "el sitio no publico peliculas" }
  $urls = @($slugs | ForEach-Object { "$base/$_" })
  $bodies = Get-ManyTexts $urls
  $movies = New-Object System.Collections.Generic.List[object]
  $shows = New-Object System.Collections.Generic.List[object]
  $seenMovies = @{}
  $seenShows = @{}
  foreach ($slug in $slugs) {
    $html = [string]$bodies["$base/$slug"]
    if (-not $html) { continue }
    $island = [regex]::Match($html, 'component-url="/_astro/showTimesControler[^"]+"[^>]*props="([^"]+)"')
    if (-not $island.Success) { continue }
    $props = [System.Net.WebUtility]::HtmlDecode($island.Groups[1].Value) | ConvertFrom-Json
    $movie = Read-Astro $props.movie
    if (-not $movie -or -not $movie.featureId -or -not $movie.title) { continue }
    $code = [string]$movie.featureId
    if (-not $seenMovies.ContainsKey($code)) {
      $seenMovies[$code] = $true
      $directors = ""
      if ($movie.director -and $movie.director.DirectorName) { $directors = [string]$movie.director.DirectorName }
      $cast = @()
      foreach ($actor in @($movie.actors)) {
        if ($actor -and $actor.ActorName) { $cast += [string]$actor.ActorName }
      }
      $release = ""
      if ([string]$movie.premierDate -match '^(\d{2})-(\d{2})-(\d{4})$') { $release = "$($Matches[1])/$($Matches[2])/$($Matches[3])" }
      $minutes = $null
      if ([string]$movie.totalRuntime -match '^\d+$') { $minutes = [int]$movie.totalRuntime }
      $poster = ""
      if ([string]$movie.posterUrl -match '^https://adminweb\.cinemadevoto\.com\.ar/media/posters/') { $poster = [string]$movie.posterUrl }
      $movies.Add(@{
        code = $code
        title = [string]$movie.title
        originalTitle = [string]$movie.originalTitle
        minutes = $minutes
        synopsis = [string]$movie.synopsis
        rating = [string]$movie.rating
        director = $directors
        cast = @($cast)
        release = $release
        poster = $poster
      })
    }
    foreach ($day in @($movie.showTimes)) {
      if (-not $day -or -not $day.funcion) { continue }
      foreach ($group in @($day.funcion.Keys)) {
        foreach ($show in @($day.funcion[$group])) {
          if (-not $show -or -not $show.ScheduleId -or -not $show.StartTime) { continue }
          if ([string]$show.TheatreId -ne "170") { continue }
          $scheduleId = [string]$show.ScheduleId
          if ($seenShows.ContainsKey($scheduleId)) { continue }
          $rawDate = [string]$show.ScheduleDate
          if ($rawDate -notmatch '^(\d{4})(\d{2})(\d{2})$') { continue }
          $iso = "$($Matches[1])-$($Matches[2])-$($Matches[3])"
          try { $when = [datetime]::ParseExact($iso, "yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture) } catch { continue }
          if ($when -lt $from -or $when -gt $to) { continue }
          $seenShows[$scheduleId] = $true
          $format = [string]$show.TechnologyName
          if (-not $format) { $format = "2D" }
          if ($day.isInfinityVision) { $format = "$format IV" }
          $performance = [string]$show.Performance
          $url = ""
          if ($performance) { $url = "https://web.cinemadevoto.com.ar/carrito?df=170-$rawDate-$code-$scheduleId-$performance" }
          $shows.Add(@{
            id = "devoto-170-$scheduleId"
            code = $code
            cinemaId = "devoto"
            date = $iso
            time = [string]$show.StartTime
            format = $format
            language = $(if ([string]$show.Dubbed -eq "1") { "doblada" } else { "original" })
            url = $url
          })
        }
      }
    }
  }
  if ($movies.Count -eq 0) { throw "el sitio no publico la ficha de las peliculas" }
  Write-Host "devoto peliculas $($movies.Count) funciones $($shows.Count)"
  return @{ movies = $movies.ToArray(); showtimes = $shows.ToArray() }
}

function Convert-AtlasDay($raw) {
  if ($raw -is [datetime]) {
    return $raw.ToString("yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture)
  }
  if ([string]$raw -match '(\d{4}-\d{2}-\d{2})') { return $Matches[1] }
  return ""
}

function Read-AtlasFilm([string]$html) {
  $film = @{
    originalTitle = ""
    synopsis = ""
    rating = ""
    director = ""
    cast = @()
    minutes = $null
    poster = ""
  }
  if (-not $html) { return $film }
  $block = [regex]::Match($html, '(?s)<script type="application/ld\+json">(.*?)</script>')
  if ($block.Success) {
    $parsed = Convert-JsonSafe $block.Groups[1].Value
    $nodes = @()
    if ($parsed -and $parsed.'@graph') { $nodes = @(Unwrap $parsed.'@graph') }
    elseif ($parsed) { $nodes = @($parsed) }
    foreach ($node in $nodes) {
      if (-not $node -or [string]$node.'@type' -ne "Movie") { continue }
      if ($node.alternateName) { $film.originalTitle = [string]$node.alternateName }
      if ($node.description) { $film.synopsis = [string]$node.description }
      if ($node.contentRating) { $film.rating = [string]$node.contentRating }
      if ([string]$node.image -match '^https://(www\.)?atlascines\.com/images/posters/') { $film.poster = [string]$node.image }
      if ([string]$node.duration -match 'PT(?:(\d+)H)?(?:(\d+)M)?') {
        $hours = 0
        $mins = 0
        if ($Matches[1]) { $hours = [int]$Matches[1] }
        if ($Matches[2]) { $mins = [int]$Matches[2] }
        $film.minutes = ($hours * 60) + $mins
      }
      $directors = @()
      foreach ($person in @(Unwrap $node.director)) {
        if ($person -and $person.name) { $directors += [string]$person.name }
      }
      if ($directors.Count -gt 0) { $film.director = ($directors -join ", ") }
      $names = @()
      foreach ($actor in @(Unwrap $node.actor)) {
        if ($actor -and $actor.name) { $names += [string]$actor.name }
      }
      $cut = [array]::IndexOf($names, "Director")
      if ($cut -ge 0) {
        if ($cut -gt 0) { $film.cast = @($names[0..($cut - 1)]) }
        if (-not $film.director -and $cut -lt ($names.Count - 1)) {
          $film.director = (@($names[($cut + 1)..($names.Count - 1)]) -join ", ")
        }
      } else {
        $film.cast = @($names)
      }
      break
    }
  }
  if (-not $film.originalTitle -and $html -match 'Título original:\s*([^<]+)') {
    $film.originalTitle = [System.Net.WebUtility]::HtmlDecode($Matches[1]).Trim()
  }
  if (-not $film.synopsis -and $html -match '(?s)<p class="sinopsis">(.*?)</p>') {
    $film.synopsis = [System.Net.WebUtility]::HtmlDecode(($Matches[1] -replace '<[^>]+>', '')).Trim()
  }
  return $film
}

function Get-Atlas {
  $today = Get-ArgentinaToday
  $from = $today.AddDays(-1)
  $to = $today.AddDays(35)
  $byPage = @{
    "https://www.atlascines.com/cines/caballito" = "atlas-caballito"
    "https://www.atlascines.com/cines/flores" = "atlas-flores"
    "https://www.atlascines.com/cines/liniers" = "atlas-liniers"
    "https://www.atlascines.com/cines/alcorta" = "atlas-alcorta"
    "https://www.atlascines.com/cines/patio-bullrich" = "atlas-bullrich"
    "https://www.atlascines.com/cines/catan" = "atlas-catan"
    "https://www.atlascines.com/cines/nordelta" = "atlas-nordelta"
  }
  $raw = $script:http.GetStringAsync("https://www.atlascines.com/cines/horarios.json").GetAwaiter().GetResult()
  $feed = Convert-JsonSafe $raw
  if (-not $feed -or -not $feed.complejos) { throw "Atlas no publico el JSON de horarios" }
  $shows = New-Object System.Collections.Generic.List[object]
  $movieSeed = @{}
  $pageUrls = New-Object System.Collections.Generic.List[string]
  foreach ($complex in @(Unwrap $feed.complejos)) {
    $page = [string]$complex.pagina
    if (-not $byPage.ContainsKey($page)) { continue }
    $cinemaId = [string]$byPage[$page]
    foreach ($show in @(Unwrap $complex.funciones)) {
      if (-not $show -or -not $show.id_funcion -or -not $show.id_pelicula) { continue }
      $iso = Convert-AtlasDay $show.fecha
      if (-not $iso) { continue }
      try { $day = [datetime]::ParseExact($iso, "yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture) } catch { continue }
      if ($day -lt $from -or $day -gt $to) { continue }
      $time = [string]$show.hora
      if ($time -notmatch '^\d{1,2}:\d{2}') { continue }
      $code = [string]$show.id_pelicula
      $format = [string]$show.formato
      if (-not $format) { $format = "2D" }
      $format = ($format -replace '(?i)INFINITY VISION', 'IV').Trim()
      $url = [string]$show.comprar
      if ($url -notmatch '^https://www\.atlascines\.com/carrito\?') { $url = "" }
      $presale = $false
      if ($show.preventa -is [bool]) { $presale = [bool]$show.preventa }
      elseif ([string]$show.preventa -match '^(?i)true$') { $presale = $true }
      $shows.Add(@{
        id = "atlas-$cinemaId-$($show.id_funcion)"
        code = $code
        cinemaId = $cinemaId
        date = $iso
        time = $time
        format = $format
        language = $(if ([string]$show.version -match '(?i)doblad') { "doblada" } else { "original" })
        url = $url
        presale = $presale
      })
      if (-not $movieSeed.ContainsKey($code)) {
        $release = ""
        $estreno = Convert-AtlasDay $show.estreno
        if ($estreno -match '^(\d{4})-(\d{2})-(\d{2})$') { $release = "$($Matches[3])/$($Matches[2])/$($Matches[1])" }
        $minutes = $null
        if ([string]$show.duracion_min -match '^\d+$') { $minutes = [int]$show.duracion_min }
        $filmPage = [string]$show.pagina_pelicula
        $movieSeed[$code] = @{
          code = $code
          title = [string]$show.pelicula
          originalTitle = ""
          minutes = $minutes
          synopsis = ""
          rating = [string]$show.clasificacion
          director = ""
          cast = @()
          release = $release
          poster = ""
          page = $filmPage
        }
        if ($filmPage -match '^https://www\.atlascines\.com/pelicula/') { [void]$pageUrls.Add($filmPage) }
      }
    }
  }
  $bodies = Get-ManyTexts @($pageUrls | Sort-Object -Unique)
  $movies = New-Object System.Collections.Generic.List[object]
  foreach ($code in @($movieSeed.Keys)) {
    $movie = $movieSeed[$code]
    $film = Read-AtlasFilm ([string]$bodies[[string]$movie.page])
    if ($film.originalTitle) { $movie.originalTitle = $film.originalTitle }
    if ($film.synopsis) { $movie.synopsis = $film.synopsis }
    if ($film.rating) { $movie.rating = $film.rating }
    if ($film.director) { $movie.director = $film.director }
    if (@($film.cast).Count -gt 0) { $movie.cast = @($film.cast) }
    if ($film.minutes) { $movie.minutes = $film.minutes }
    if ($film.poster) { $movie.poster = $film.poster }
    $movies.Add(@{
      code = $movie.code
      title = $movie.title
      originalTitle = $movie.originalTitle
      minutes = $movie.minutes
      synopsis = $movie.synopsis
      rating = $movie.rating
      director = $movie.director
      cast = @($movie.cast)
      release = $movie.release
      poster = [string]$movie.poster
    })
  }
  if ($shows.Count -eq 0) { throw "Atlas no publico funciones" }
  Write-Host "atlas peliculas $($movies.Count) funciones $($shows.Count)"
  return @{ movies = $movies.ToArray(); showtimes = $shows.ToArray() }
}

function Get-Ultracine([string]$base, [string]$vendor, [hashtable]$allowed) {
  $today = Get-ArgentinaToday
  $from = $today.AddDays(-1)
  $to = $today.AddDays(35)
  $page = $script:http.GetStringAsync("$base/").GetAwaiter().GetResult()
  $codes = @([regex]::Matches($page, 'data-cod="(\d+)"') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ -and $_ -ne "0" -and -not $allowed.ContainsKey($_) } | Sort-Object -Unique)
  Write-Host "$vendor pagina $($page.Length) codigos $($codes.Count)"
  $detailUrls = @($codes | ForEach-Object { "$base/Peliculas/GetDetallePelicula?codPelicula=$_" })
  $complexUrls = @($codes | ForEach-Object { "$base/Peliculas/GetComplejosParaPelicula?codPelicula=$_" })
  $bodies = Get-ManyTexts ($detailUrls + $complexUrls)
  if ($codes.Count -gt 0) {
    $sample = [string]$bodies["$base/Peliculas/GetDetallePelicula?codPelicula=$($codes[0])"]
    Write-Host "$vendor detalle $($codes[0]) len $($sample.Length)"
  }
  $movies = New-Object System.Collections.Generic.List[object]
  $pairs = New-Object System.Collections.Generic.List[object]
  foreach ($code in $codes) {
    $detail = Convert-JsonSafe $bodies["$base/Peliculas/GetDetallePelicula?codPelicula=$code"]
    if (-not $detail -or -not $detail.titulo) { continue }
    $directors = @(Unwrap $detail.directores | Where-Object { $_ })
    $cast = @(Unwrap $detail.actores | Where-Object { $_ })
    $synopsis = if ($detail.sinopsis) { [string]$detail.sinopsis } else { [string]$detail.sinopsisCorta }
    $poster = ""
    if ([string]$detail.imagen -match '^[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$') {
      $poster = "https://www.multiplex.com.ar/images/posters/$($detail.imagen)"
    }
    $movies.Add(@{
      code = "$code"
      title = [string]$detail.titulo
      originalTitle = [string]$detail.tituloOriginal
      minutes = $detail.duracion
      synopsis = $synopsis
      rating = [string]$detail.clasificacion
      director = ($directors -join ", ")
      cast = @($cast)
      release = [string]$detail.estreno
      poster = $poster
    })
    $complexes = Unwrap (Convert-JsonSafe $bodies["$base/Peliculas/GetComplejosParaPelicula?codPelicula=$code"])
    foreach ($complex in $complexes) {
      $id = [string]$complex.codComplejo
      if (-not $allowed.ContainsKey($id)) { continue }
      [void]$pairs.Add(@{ code = "$code"; complex = $id; cinemaId = [string]$allowed[$id] })
    }
  }
  $dateUrls = @($pairs | ForEach-Object { "$base/Peliculas/GetFechasDisponibles?codComplejo=$($_.complex)&codPelicula=$($_.code)" })
  $dateBodies = Get-ManyTexts $dateUrls
  $jobs = New-Object System.Collections.Generic.List[object]
  foreach ($pair in $pairs) {
    $rawDates = Unwrap (Convert-JsonSafe $dateBodies["$base/Peliculas/GetFechasDisponibles?codComplejo=$($pair.complex)&codPelicula=$($pair.code)"])
    foreach ($rawDate in $rawDates) {
      if (-not $rawDate) { continue }
      $iso = ""
      if ($rawDate -is [datetime]) {
        $iso = $rawDate.ToString("yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture)
      } elseif ([string]$rawDate -match '(\d{4}-\d{2}-\d{2})') {
        $iso = $Matches[1]
      }
      if (-not $iso) { continue }
      try { $day = [datetime]::ParseExact($iso, "yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture) } catch { continue }
      if ($day -lt $from -or $day -gt $to) { continue }
      [void]$jobs.Add(@{ code = $pair.code; complex = $pair.complex; cinemaId = $pair.cinemaId; date = $iso })
    }
  }
  $showUrls = @($jobs | ForEach-Object { "$base/Peliculas/GetCacheFuncionesComplejoPeliculaFecha?complejoId=$($_.complex)&codPelicula=$($_.code)&fecha=$($_.date)" })
  $showBodies = Get-ManyTexts $showUrls
  $shows = New-Object System.Collections.Generic.List[object]
  foreach ($job in $jobs) {
    $blocks = Unwrap (Convert-JsonSafe $showBodies["$base/Peliculas/GetCacheFuncionesComplejoPeliculaFecha?complejoId=$($job.complex)&codPelicula=$($job.code)&fecha=$($job.date)"])
    foreach ($block in $blocks) {
      foreach ($show in @(Unwrap $block.funciones)) {
        if (-not $show -or -not $show.horaComienzoOriginal) { continue }
        $shows.Add(@{
          id = "$vendor-$($job.complex)-$($show.codFuncion)"
          code = $job.code
          cinemaId = $job.cinemaId
          date = $job.date
          time = [string]$show.horaComienzoOriginal
          format = [string]$block.tecnologiaNombre
          language = $(if ($show.doblada) { "doblada" } else { "original" })
        })
      }
    }
  }
  Write-Host "$vendor pares $($pairs.Count) fechas $($jobs.Count)"
  Write-Host "$vendor peliculas $($movies.Count) funciones $($shows.Count)"
  return @{ movies = $movies.ToArray(); showtimes = $shows.ToArray() }
}

function Get-Showcase {
  $allowed = @{
    "11" = "showcase-haedo"
    "13" = "showcase-norcenter"
    "14" = "showcase-belgrano"
    "15" = "showcase-quilmes"
    "18" = "showcase-imax"
  }
  $catalog = Convert-JsonSafe $script:http.GetStringAsync("https://api.voyalcine.net/films").GetAwaiter().GetResult()
  $films = @(Unwrap $catalog | Where-Object { $_.id })
  $urls = @($films | ForEach-Object { "https://api.voyalcine.net/films/$($_.id)/tree" })
  $bodies = Get-ManyTexts $urls
  $movies = New-Object System.Collections.Generic.List[object]
  $shows = New-Object System.Collections.Generic.List[object]
  foreach ($film in $films) {
    $tree = Convert-JsonSafe $bodies["https://api.voyalcine.net/films/$($film.id)/tree"]
    if (-not $tree -or -not $tree.name) { continue }
    $countBefore = $shows.Count
    $days = $tree.days
    if (-not $days) { continue }
    foreach ($prop in @($days.PSObject.Properties)) {
      $date = [string]$prop.Name
      if ($date -notmatch '^\d{4}-\d{2}-\d{2}$') { continue }
      foreach ($cinema in @(Unwrap $prop.Value)) {
        $cinemaKey = [string]$cinema.id
        if (-not $allowed.ContainsKey($cinemaKey)) { continue }
        foreach ($format in @(Unwrap $cinema.formats)) {
          $screen = Convert-ScreenFormat ([string]$format.formatDescription)
          foreach ($perf in @(Unwrap $format.performances)) {
            $time = [string]$perf.showTime
            if ($time.StartsWith("N ")) { $time = $time.Substring(2).Trim() }
            if ($time -notmatch '^\d{1,2}:\d{2}') { continue }
            $shows.Add(@{
              id = "showcase-$($perf.performanceId)"
              code = "$($film.id)"
              cinemaId = [string]$allowed[$cinemaKey]
              date = $date
              time = $time
              format = $screen.format
              language = $screen.language
              url = "https://entradas.todoshowcase.com/showcase/pelicula.aspx?filmid=$($film.id)&perf=$($perf.performanceId)&cinema=$($cinema.id)&date=$date&show=$($format.showId)"
            })
          }
        }
      }
    }
    if ($shows.Count -gt $countBefore) {
      $poster = ""
      if ([string]$film.id -match '^\d+$') { $poster = "https://static.voyalcine.net/Uploads/i$($film.id).jpg" }
      $movies.Add(@{
        code = "$($film.id)"
        title = [string]$tree.name
        originalTitle = ""
        minutes = $null
        synopsis = ""
        rating = ""
        director = ""
        cast = @()
        release = ""
        poster = $poster
      })
    }
  }
  Write-Host "showcase peliculas $($movies.Count) funciones $($shows.Count)"
  return @{ movies = $movies.ToArray(); showtimes = $shows.ToArray() }
}

function Decode-Page([byte[]]$bytes) {
  $utf8 = New-Object Text.UTF8Encoding $false, $true
  try { return $utf8.GetString($bytes) } catch {}
  return [Text.Encoding]::GetEncoding(1252).GetString($bytes)
}

function Get-Cinemacenter {
  $resp = $null
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    try {
      $msg = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Get, "https://www.cinemacenter.com.ar/horarios")
      [void]$msg.Headers.TryAddWithoutValidation("Cookie", "cityid=5")
      $resp = $script:http.SendAsync($msg).GetAwaiter().GetResult()
      break
    } catch {
      Write-Host "CINEMACENTER intento $attempt $($_.Exception.GetBaseException().Message)"
      if ($attempt -eq 3) { throw }
      Start-Sleep -Seconds 2
    }
  }
  $bytes = $resp.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
  $page = Decode-Page $bytes
  if ($page -notmatch 'id="divTitleCity">Florencio Varela') { throw "Cinemacenter no abrió Florencio Varela" }
  $movies = New-Object System.Collections.Generic.List[object]
  $shows = New-Object System.Collections.Generic.List[object]
  $byTitle = @{}
  $posterByTitle = @{}
  foreach ($card in [regex]::Matches($page, 'img_movies/(\d+)_img1\.jpg[\s\S]{0,280}?cartelera#\d+">([^<]+)</a>')) {
    $posterKey = [regex]::Replace($card.Groups[2].Value.ToLower(), "[^a-z0-9]", "")
    $posterByTitle[$posterKey] = "https://www.cinemacenter.com.ar/img_movies/$($card.Groups[1].Value)_img1.jpg"
  }
  $links = [regex]::Matches($page, "seleccionarMovie\('([^']*)','([^']*)',(\d+),(\d+),(\d+)\)"">([^<]+)</a>")
  $variants = New-Object System.Collections.Generic.List[object]
  foreach ($link in $links) {
    $parsed = Split-BillTitle $link.Groups[6].Value
    $key = $parsed.title.ToLower()
    if (-not $byTitle.ContainsKey($key)) {
      $byTitle[$key] = [string]$link.Groups[4].Value
      $poster = ""
      $posterKey = [regex]::Replace($parsed.title.ToLower(), "[^a-z0-9]", "")
      if ($posterByTitle.ContainsKey($posterKey)) { $poster = [string]$posterByTitle[$posterKey] }
      $movies.Add(@{
        code = [string]$link.Groups[4].Value
        title = $parsed.title
        originalTitle = ""
        minutes = $null
        synopsis = ""
        rating = ""
        director = ""
        cast = @()
        release = ""
        poster = $poster
      })
    }
    [void]$variants.Add(@{
      code = [string]$byTitle[$key]
      cinema = [string]$link.Groups[3].Value
      show = [string]$link.Groups[4].Value
      city = [string]$link.Groups[5].Value
      format = $parsed.format
      language = $parsed.language
    })
  }
  foreach ($variant in $variants) {
    $body = "showId=$($variant.show)&cityId=$($variant.city)&cinemaId=$($variant.cinema)"
    $content = New-Object System.Net.Http.StringContent($body, [Text.Encoding]::UTF8, "application/x-www-form-urlencoded")
    $post = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, "https://www.cinemacenter.com.ar/modules/parts/ajax_horariosShow.php")
    $post.Content = $content
    [void]$post.Headers.TryAddWithoutValidation("Cookie", "cityid=5")
    try {
      $answer = $script:http.SendAsync($post).GetAwaiter().GetResult()
      $html = Decode-Page $answer.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
    } catch { continue }
    $times = [regex]::Matches($html, "selectTime4Buy\('(\d+)','(\d+)','(\d+)','(\d+)','([^']+)'\)[^>]*>([^<]+)</a>")
    foreach ($time in $times) {
      $clock = $time.Groups[6].Value.Trim()
      $stamp = $time.Groups[5].Value
      $clockMatch = [regex]::Match($clock, '^\d{1,2}:\d{2}$')
      $dateMatch = [regex]::Match($stamp, '^(\d{4}-\d{2}-\d{2})')
      if (-not $clockMatch.Success -or -not $dateMatch.Success) { continue }
      $shows.Add(@{
        id = "cinemacenter-$($time.Groups[4].Value)"
        code = $variant.code
        cinemaId = "cinemacenter-varela"
        date = $dateMatch.Groups[1].Value
        time = $clock
        format = $variant.format
        language = $variant.language
        post = @{
          action = "https://miboleteria.com.ar/compraExterna.php"
          fields = @{
            cineId = $time.Groups[1].Value
            showId = $time.Groups[2].Value
            cityId = $time.Groups[3].Value
            performanceId = $time.Groups[4].Value
            performanceDate = $stamp
          }
        }
      })
    }
  }
  Write-Host "cinemacenter peliculas $($movies.Count) funciones $($shows.Count)"
  return @{ movies = $movies.ToArray(); showtimes = $shows.ToArray() }
}

function Get-Gaumont {
  $request = New-Object System.Net.Http.HttpRequestMessage("GET", "https://www.cinegaumont.ar/")
  [void]$request.Headers.TryAddWithoutValidation("Accept", "text/html,application/xhtml+xml")
  [void]$request.Headers.TryAddWithoutValidation("Accept-Language", "es-AR,es;q=0.9")
  $response = $script:http.SendAsync($request).GetAwaiter().GetResult()
  $page = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
  if (-not $response.IsSuccessStatusCode) { throw "HTTP $([int]$response.StatusCode)" }
  $seen = @{}
  $dates = New-Object System.Collections.Generic.List[object]
  $pattern = '\\"fecha\\":\\"(\d{4}-\d{2}-\d{2})\\",\\"fecha_format\\":\\"(\d{2}/\d{2}/\d{4})\\"'
  foreach ($match in [regex]::Matches($page, $pattern)) {
    $iso = $match.Groups[1].Value
    if ($seen.ContainsKey($iso)) { continue }
    $seen[$iso] = $true
    [void]$dates.Add(@{ iso = $iso; label = $match.Groups[2].Value })
  }
  if ($dates.Count -eq 0) { throw "el sitio no publico fechas" }
  $movies = @{}
  $shows = New-Object System.Collections.Generic.List[object]
  foreach ($day in $dates) {
    $fecha = [uri]::EscapeDataString($day.label)
    $url = "https://apifront.cinexo.com.ar/mobile/consultas/peliculas/PeliculasConFuncionesYHorarios?idComplejo=372001&fecha=$fecha"
    $payload = Convert-JsonSafe ($script:http.GetStringAsync($url).GetAwaiter().GetResult())
    if (-not $payload -or -not $payload.success -or -not $payload.data) { continue }
    $byCode = @{}
    foreach ($film in @(Unwrap $payload.data.datos)) {
      $code = [string]$film.peliculas_codigo
      if ($code) { $byCode[$code] = $film }
    }
    foreach ($show in @(Unwrap $payload.data.funciones)) {
      $code = [string]$show.codPelicula
      $film = $byCode[$code]
      $time = [string]$show.hora
      if (-not $film -or $time -notmatch '^\d{1,2}:\d{2}$') { continue }
      if (-not $movies.ContainsKey($code)) {
        $cast = @()
        if ($film.actores) {
          $cast = @([string]$film.actores -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        }
        $rating = switch ([string]$film.peliculas_clasificacion) {
          "G" { "ATP" }
          "R-13" { "+13" }
          "R-17" { "+17" }
          default { [string]$film.peliculas_clasificacion }
        }
        $minutes = 0
        [void][int]::TryParse([string]$film.peliculas_duracion, [ref]$minutes)
        $poster = ""
        if ([string]$film.imagen -match '^https://firebasestorage\.googleapis\.com/v0/b/cinexo-lastipas\.appspot\.com/o/Peliculas') {
          $poster = [string]$film.imagen
        }
        $movies[$code] = @{
          code = $code
          title = [string]$film.peliculas_nombre
          minutes = $(if ($minutes -gt 0) { $minutes } else { $null })
          director = ([string]$film.director).Trim()
          cast = $cast
          rating = $rating
          synopsis = (([string]$film.peliculas_sinopsis) -replace '\s+', ' ').Trim()
          release = [string]$film.fecha_estreno
          poster = $poster
        }
      }
      $screen = Convert-ScreenFormat ([string]$show.formato)
      [void]$shows.Add(@{
        id = "gaumont-$($show._id)"
        code = $code
        cinemaId = "gaumont"
        date = $day.iso
        time = $time
        format = $screen.format
        language = "original"
        url = "https://www.cinegaumont.ar/es-AR/programacion/$code"
      })
    }
  }
  Write-Host "gaumont peliculas $($movies.Count) funciones $($shows.Count)"
  return @{ movies = @($movies.Values); showtimes = $shows.ToArray() }
}

function Pack-Vendor($block) {
  if (-not $block) { return @{ movies = @(); showtimes = @() } }
  return @{ movies = @($block.movies); showtimes = @($block.showtimes) }
}

function Norm-Title([string]$value) {
  $formD = ([string]$value).Normalize([Text.NormalizationForm]::FormD)
  $builder = New-Object System.Text.StringBuilder
  foreach ($char in $formD.ToCharArray()) {
    if ([Globalization.CharUnicodeInfo]::GetUnicodeCategory($char) -ne [Globalization.UnicodeCategory]::NonSpacingMark) {
      [void]$builder.Append($char)
    }
  }
  return (($builder.ToString().ToLowerInvariant() -replace '[^a-z0-9]+', ' ').Trim())
}

function Youtube-Id([string]$url) {
  $text = [string]$url
  if ($text -match '(?:youtube\.com/watch\?v=|youtu\.be/|youtube\.com/embed/)([A-Za-z0-9_-]{11})') { return $Matches[1] }
  return ""
}

function Youtube-Watch([string]$id) {
  if ($id -match '^[A-Za-z0-9_-]{11}$') { return "https://www.youtube.com/watch?v=$id" }
  return ""
}

function Get-YoutubeTitle([string]$id) {
  $watch = Youtube-Watch $id
  if (-not $watch) { return "" }
  try {
    $json = $script:http.GetStringAsync("https://www.youtube.com/oembed?format=json&url=$([uri]::EscapeDataString($watch))").GetAwaiter().GetResult()
    $parsed = Convert-JsonSafe $json
    return [string]$parsed.title
  } catch {
    return ""
  }
}

function Get-TrailerKind([string]$title) {
  $text = Norm-Title $title
  if ($text -match 'subtitul|(^| )sub( |$)') { return "subtitulado" }
  if ($text -match 'doblad|(^| )dob( |$)|espanol latino|castellano') { return "doblado" }
  return "original"
}

function Test-TrailerTitle([string]$title) {
  $text = Norm-Title $title
  if ($text -match 'reaction|reaccion|explicad|final explicado|easter egg|behind the scenes|detras de') { return $false }
  return $text -match 'trailer|traileres|teaser'
}

function Test-OfficialChannel([string]$channel) {
  $text = Norm-Title $channel
  return $text -match 'disney|warner|sony|universal|paramount|uip|fox|marvel|bf distribution|buena vista|diamond|century|dreamworks|lionsgate|andes|maco|imagen|imagem|cinecolor|distribution|pictures|studios|latinoamerica|latam|a24|neon|hbo|netflix|mubi|searchlight|focus features|mgm|cinepolis|moving pics|campo cine|cineteca|gps audiovisual|multiplex|cinemark|gaumont|showcase'
}

function Test-SameFilmTitle([string]$left, [string]$right) {
  $a = Norm-Title $left
  $b = Norm-Title $right
  if (-not $a -or -not $b) { return $false }
  if ($a -eq $b) { return $true }
  $gap = [Math]::Abs($a.Length - $b.Length)
  if ($gap -gt 3) { return $false }
  return $a.StartsWith($b) -or $b.StartsWith($a)
}

function Test-TrailerMatch([string]$trailerTitle, [string]$title, [string]$originalTitle) {
  $hay = Norm-Title $trailerTitle
  if (-not $hay) { return $false }
  $stop = @('el','la','los','las','de','del','the','a','an','y','and','en','un','una','of','movie','pelicula')
  foreach ($name in @($title, $originalTitle)) {
    $full = Norm-Title $name
    if (-not $full) { continue }
    $phrase = [regex]::Match($hay, "(^| )$([regex]::Escape($full))(?=$| )")
    if ($phrase.Success) {
      $before = $hay.Substring(0, $phrase.Index).Trim()
      $prev = @($before -split ' ' | Where-Object { $_ }) | Select-Object -Last 1
      $rest = $hay.Substring($phrase.Index + $phrase.Length).Trim()
      $next = @($rest -split ' ' | Where-Object { $_ }) | Select-Object -First 1
      $leadOk = -not $prev -or $prev -match '^(trailer|traileres|teaser|oficial|official|de|the)$'
      $tailOk = -not $next -or $next -match '^(trailer|traileres|teaser|oficial|official|subtitulado|subtitulos|subtitulada|sub|doblado|doblada|espanol|latino|castellano|hd|nuevo|nueva|final|mundial|movie|pelicula|20[0-9][0-9])$'
      if ($leadOk -and $tailOk) { return $true }
    }
    $needles = @($full -split ' ' | Where-Object { $_ -and ($stop -notcontains $_) })
    if ($needles.Count -le 1) { continue }
    $ok = $true
    foreach ($needle in $needles) {
      if ($hay -notmatch "(^| )$([regex]::Escape($needle))") { $ok = $false; break }
    }
    if ($ok) { return $true }
  }
  return $false
}

function Test-OfficialTrailer($item) {
  if (-not $item) { return $false }
  if (Test-OfficialChannel ([string]$item.channel)) { return $true }
  if ([string]$item.channel) { return $false }
  return (Norm-Title ([string]$item.title)) -match 'oficial|official'
}

function Search-YoutubeTrailers([string]$query) {
  $url = "https://www.youtube.com/results?search_query=$([uri]::EscapeDataString($query))"
  try {
    $html = $script:http.GetStringAsync($url).GetAwaiter().GetResult()
  } catch {
    return @()
  }
  $results = @()
  foreach ($match in [regex]::Matches([string]$html, '"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"')) {
    $start = $match.Index
    $length = [Math]::Min(2400, ([string]$html).Length - $start)
    $chunk = ([string]$html).Substring($start, $length)
    $title = [regex]::Match($chunk, '"title":\{"runs":\[\{"text":"(.*?)"\}').Groups[1].Value
    $channel = [regex]::Match($chunk, '"ownerText":\{"runs":\[\{"text":"(.*?)"').Groups[1].Value
    if (-not $channel) { $channel = [regex]::Match($chunk, '"longBylineText":\{"runs":\[\{"text":"(.*?)"').Groups[1].Value }
    if (-not (Test-TrailerTitle $title)) { continue }
    $results += @{ id = $match.Groups[1].Value; title = $title; channel = $channel; kind = (Get-TrailerKind $title) }
    if ($results.Count -ge 10) { break }
  }
  return $results
}

function Pick-Trailer($results, [string]$kind, [string]$title, [string]$originalTitle) {
  $pool = @($results | Where-Object { $_.kind -eq $kind -and (Test-TrailerMatch $_.title $title $originalTitle) -and (Test-OfficialTrailer $_) })
  if ($pool.Count) { return $pool[0] }
  return $null
}

function Parse-YoutubeSearch([string]$html) {
  $results = @()
  if (-not $html) { return $results }
  foreach ($match in [regex]::Matches($html, '"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"')) {
    $start = $match.Index
    $length = [Math]::Min(2400, $html.Length - $start)
    $chunk = $html.Substring($start, $length)
    $title = [regex]::Match($chunk, '"title":\{"runs":\[\{"text":"(.*?)"\}').Groups[1].Value
    $channel = [regex]::Match($chunk, '"ownerText":\{"runs":\[\{"text":"(.*?)"').Groups[1].Value
    if (-not $channel) { $channel = [regex]::Match($chunk, '"longBylineText":\{"runs":\[\{"text":"(.*?)"').Groups[1].Value }
    if (-not (Test-TrailerTitle $title)) { continue }
    $results += @{ id = $match.Groups[1].Value; title = $title; channel = $channel; kind = (Get-TrailerKind $title) }
    if ($results.Count -ge 10) { break }
  }
  return $results
}

function Search-QueryUrl([string]$query) {
  return "https://www.youtube.com/results?search_query=$([uri]::EscapeDataString($query))"
}

function Oembed-Url([string]$id) {
  $watch = Youtube-Watch $id
  if (-not $watch) { return "" }
  return "https://www.youtube.com/oembed?format=json&url=$([uri]::EscapeDataString($watch))"
}

function Add-TrailerFilm($films, [string]$title, [string]$originalTitle, [string]$candidate, [bool]$foreign) {
  $key = Norm-Title $title
  if (-not $key) { return }
  if (-not $films.ContainsKey($key)) {
    $films[$key] = @{ title = $title; originalTitle = $originalTitle; candidate = $candidate; foreign = $foreign }
    return
  }
  $film = $films[$key]
  if (-not $film.originalTitle -and $originalTitle) { $film.originalTitle = $originalTitle }
  if (-not $film.candidate -and $candidate) { $film.candidate = $candidate }
  if ($foreign) { $film.foreign = $true }
}

function Get-TrailersJson {
  $now = Get-Date
  if ($trailerCache.Json -and ($now - $trailerCache.At).TotalMinutes -lt 15) {
    return $trailerCache.Json
  }
  $films = @{}
  $foreignKeys = New-Object 'System.Collections.Generic.HashSet[string]'
  try {
    $cinemarkMovies = @(Invoke-Cinemark "/movies")
    $detailUrls = @{}
    foreach ($movie in $cinemarkMovies) {
      $slug = [string]$movie.slug
      if ($slug) { $detailUrls[$slug] = "https://bff.cinemark.com.ar/api/cinema/movies/slug/$([uri]::EscapeDataString($slug))" }
    }
    $detailPages = Get-ManyTexts @($detailUrls.Values)
    foreach ($movie in $cinemarkMovies) {
      $langs = @($movie.languages | ForEach-Object { [string]$_.shortName })
      $foreign = $langs -contains "SUB"
      $candidate = ""
      $detailUrl = $detailUrls[[string]$movie.slug]
      if ($detailUrl -and $detailPages.ContainsKey($detailUrl)) {
        $parsed = Convert-JsonSafe $detailPages[$detailUrl]
        $detail = if ($parsed.data) { $parsed.data } else { $parsed }
        $candidate = [string]$detail.trailerUrl
        $detailLangs = @($detail.languages | ForEach-Object { [string]$_.shortName })
        if ($detailLangs -contains "SUB") { $foreign = $true }
      }
      Add-TrailerFilm $films ([string]$movie.title) "" $candidate $foreign
    }
  } catch {
    Write-Host "TRAILER CINEMARK $($_.Exception.Message)"
  }
  try {
    $amba = Convert-JsonSafe (Get-AmbaJson)
    foreach ($vendor in @("devoto", "atlas", "multiplex", "showcase", "cinemacenter", "gaumont")) {
      $block = $amba.$vendor
      $byCode = @{}
      foreach ($movie in @($block.movies)) {
        $byCode[[string]$movie.code] = $movie
        Add-TrailerFilm $films ([string]$movie.title) ([string]$movie.originalTitle) "" $false
      }
      foreach ($show in @($block.showtimes)) {
        if ([string]$show.language -ne "doblada") { continue }
        $movie = $byCode[[string]$show.code]
        if ($movie) { [void]$foreignKeys.Add((Norm-Title ([string]$movie.title))) }
      }
    }
  } catch {
    Write-Host "TRAILER AMBA $($_.Exception.Message)"
  }
  try {
    $cinepolis = Convert-JsonSafe ([IO.File]::ReadAllText((Join-Path $root "js\cinepolis.json")))
    $byCode = @{}
    foreach ($movie in @($cinepolis.movies)) {
      $byCode[[string]$movie.code] = $movie
      Add-TrailerFilm $films ([string]$movie.title) ([string]$movie.originalTitle) "" $false
    }
    foreach ($show in @($cinepolis.showtimes)) {
      if ([string]$show.language -ne "doblada") { continue }
      $movie = $byCode[[string]$show.code]
      if ($movie) { [void]$foreignKeys.Add((Norm-Title ([string]$movie.title))) }
    }
  } catch {
    Write-Host "TRAILER CINEPOLIS $($_.Exception.Message)"
  }

  $oembedUrls = @()
  foreach ($key in @($films.Keys)) {
    $id = Youtube-Id ([string]$films[$key].candidate)
    $films[$key].candidateId = $id
    $embed = Oembed-Url $id
    if ($embed) { $oembedUrls += $embed }
  }
  $oembedPages = Get-ManyTexts $oembedUrls

  $searchUrls = @()
  foreach ($key in @($films.Keys)) {
    $film = $films[$key]
    $original = [string]$film.originalTitle
    $spanish = -not $film.foreign -and -not $foreignKeys.Contains($key)
    $candidateTitle = ""
    $embed = Oembed-Url ([string]$film.candidateId)
    if ($embed -and $oembedPages.ContainsKey($embed)) {
      $parsed = Convert-JsonSafe $oembedPages[$embed]
      $candidateTitle = [string]$parsed.title
    }
    $candidateKind = if ($candidateTitle) { Get-TrailerKind $candidateTitle } else { "" }
    $candidateOk = [bool]$film.candidateId -and $candidateTitle -and (Test-TrailerTitle $candidateTitle) -and (Test-TrailerMatch $candidateTitle ([string]$film.title) $original)
    if ($original -and -not (Test-SameFilmTitle $original ([string]$film.title))) { $spanish = $false }
    if ($candidateKind -eq "doblado" -or $candidateKind -eq "subtitulado") { $spanish = $false }
    if ((Norm-Title $candidateTitle) -match 'official trailer|official teaser') { $spanish = $false }
    $film.spanish = $spanish
    $film.candidateTitle = $candidateTitle
    $film.candidateKind = $candidateKind
    $film.candidateOk = $candidateOk
    $film.searchTitle = if ($original) { "$($film.title) $original" } else { [string]$film.title }
    if (-not ($candidateOk -and $candidateKind -eq "subtitulado")) {
      $searchUrls += Search-QueryUrl "$($film.searchTitle) trailer subtitulado"
    }
    if ($spanish -and -not ($candidateOk -and $candidateTitle -and (Test-TrailerTitle $candidateTitle))) {
      $searchUrls += Search-QueryUrl "$($film.title) trailer oficial"
    }
  }
  $searchPages = Get-ManyTexts @($searchUrls | Select-Object -Unique)

  $fallbackUrls = @()
  foreach ($key in @($films.Keys)) {
    $film = $films[$key]
    $queryUrl = Search-QueryUrl "$($film.searchTitle) trailer subtitulado"
    $picked = $null
    if ($searchPages.ContainsKey($queryUrl)) { $picked = Pick-Trailer (Parse-YoutubeSearch $searchPages[$queryUrl]) "subtitulado" ([string]$film.title) ([string]$film.originalTitle) }
    if ($picked -or ($film.candidateOk -and $film.candidateKind -eq "subtitulado")) { continue }
    if ($film.spanish) { continue }
    if (-not ($film.candidateOk -and $film.candidateKind -ne "doblado")) {
      $fallbackUrls += Search-QueryUrl "$($film.searchTitle) official trailer"
    }
  }
  $fallbackPages = Get-ManyTexts @($fallbackUrls | Select-Object -Unique)

  $trailers = @{}
  foreach ($key in @($films.Keys)) {
    $film = $films[$key]
    $original = [string]$film.originalTitle
    $resolved = $null
    $subQuery = Search-QueryUrl "$($film.searchTitle) trailer subtitulado"
    $subPicked = $null
    if ($searchPages.ContainsKey($subQuery)) { $subPicked = Pick-Trailer (Parse-YoutubeSearch $searchPages[$subQuery]) "subtitulado" ([string]$film.title) $original }
    if ($film.candidateOk -and $film.candidateKind -eq "subtitulado") {
      $resolved = @{ url = Youtube-Watch $film.candidateId; kind = "subtitulado" }
    } elseif ($subPicked) {
      $resolved = @{ url = Youtube-Watch $subPicked.id; kind = "subtitulado" }
    } elseif ($film.spanish) {
      if ($film.candidateOk -and $film.candidateKind -ne "doblado") {
        $resolved = @{ url = Youtube-Watch $film.candidateId; kind = "oficial" }
      } else {
        $queryUrl = Search-QueryUrl "$($film.title) trailer oficial"
        $picked = $null
        if ($searchPages.ContainsKey($queryUrl)) {
          $results = Parse-YoutubeSearch $searchPages[$queryUrl]
          $picked = Pick-Trailer $results "original" ([string]$film.title) $original
          if (-not $picked) { $picked = Pick-Trailer $results "subtitulado" ([string]$film.title) $original }
        }
        if ($picked) { $resolved = @{ url = Youtube-Watch $picked.id; kind = "oficial" } }
      }
    } elseif ($film.candidateOk -and $film.candidateKind -ne "doblado") {
      $resolved = @{ url = Youtube-Watch $film.candidateId; kind = "original" }
    } else {
      $fallbackUrl = Search-QueryUrl "$($film.searchTitle) official trailer"
      $picked = $null
      if ($fallbackPages.ContainsKey($fallbackUrl)) {
        $picked = Pick-Trailer (Parse-YoutubeSearch $fallbackPages[$fallbackUrl]) "original" ([string]$film.title) $original
      }
      if ($picked) { $resolved = @{ url = Youtube-Watch $picked.id; kind = "original" } }
    }
    if (-not $resolved -and $film.candidateId -and -not $film.candidateTitle) {
      $resolved = @{ url = Youtube-Watch $film.candidateId; kind = $(if ($film.spanish) { "oficial" } else { "original" }) }
    }
    if ($resolved) {
      $trailers[$key] = $resolved
      if ($original) { $trailers[(Norm-Title $original)] = $resolved }
    }
  }
  $json = $trailers | ConvertTo-Json -Depth 5 -Compress
  $trailerCache.At = $now
  $trailerCache.Json = $json
  return $json
}

function Get-AmbaJson {
  $now = Get-Date
  if ($ambaCache.Json -and ($now - $ambaCache.At).TotalMinutes -lt 15) {
    return $ambaCache.Json
  }
  $errors = @{}
  $devoto = @{ movies = @(); showtimes = @() }
  $atlas = @{ movies = @(); showtimes = @() }
  $multiplex = @{ movies = @(); showtimes = @() }
  $showcase = @{ movies = @(); showtimes = @() }
  $cinemacenter = @{ movies = @(); showtimes = @() }
  $gaumont = @{ movies = @(); showtimes = @() }
  try {
    $devoto = Get-Devoto
  } catch { Write-Host "DEVOTO $($_.Exception.Message)"; $errors.devoto = $true }
  try {
    $atlas = Get-Atlas
  } catch { Write-Host "ATLAS $($_.Exception.Message)"; $errors.atlas = $true }
  try {
    $multiplex = Get-Ultracine "https://www.multiplex.com.ar" "multiplex" @{
      "182" = "multiplex-belgrano"
      "184" = "multiplex-lavalle"
      "187" = "multiplex-pilar"
      "180" = "multiplex-canning"
    }
  } catch { Write-Host "MULTIPLEX $($_.Exception.Message)"; $errors.multiplex = $true }
  try { $showcase = Get-Showcase } catch { Write-Host "SHOWCASE $($_.Exception.Message)"; $errors.showcase = $true }
  try { $cinemacenter = Get-Cinemacenter } catch { Write-Host "CINEMACENTER $($_.Exception.Message)"; $errors.cinemacenter = $true }
  try { $gaumont = Get-Gaumont } catch { Write-Host "GAUMONT $($_.Exception.Message)"; $errors.gaumont = $true }
  $json = @{
    devoto = Pack-Vendor $devoto
    atlas = Pack-Vendor $atlas
    multiplex = Pack-Vendor $multiplex
    showcase = Pack-Vendor $showcase
    cinemacenter = Pack-Vendor $cinemacenter
    gaumont = Pack-Vendor $gaumont
    errors = $errors
  } | ConvertTo-Json -Depth 8 -Compress
  $total = @($devoto.showtimes).Count + @($atlas.showtimes).Count + @($multiplex.showtimes).Count + @($showcase.showtimes).Count + @($cinemacenter.showtimes).Count + @($gaumont.showtimes).Count
  if ($total -gt 0) {
    $ambaCache.At = Get-Date
    $ambaCache.Json = $json
  }
  return $json
}

function Invoke-Cinemark([string]$path) {
  $url = "https://bff.cinemark.com.ar/api/cinema$path"
  $upstream = New-Object System.Net.Http.HttpRequestMessage("GET", $url)
  [void]$upstream.Headers.TryAddWithoutValidation("country", "AR")
  [void]$upstream.Headers.TryAddWithoutValidation("Accept", "application/json")
  $remote = $script:http.SendAsync($upstream).GetAwaiter().GetResult()
  $text = $remote.Content.ReadAsStringAsync().GetAwaiter().GetResult()
  if ([int]$remote.StatusCode -ge 400) { throw "cinemark $path $([int]$remote.StatusCode)" }
  $parsed = Convert-JsonSafe $text
  return $parsed.data
}

function Export-Cartelera {
  $amba = Convert-JsonSafe (Get-AmbaJson)
  $movies = @(Invoke-Cinemark "/movies")
  $theaters = @(Invoke-Cinemark "/theaters")
  $allowed = @(
    "abasto", "caballito", "dot", "palermo", "parquebrown", "puertomadero",
    "altoavellaneda", "malvinasargentinas", "moreno", "moron", "quilmes",
    "sanjusto", "soleil", "temperley", "tortugas", "unicenter"
  )
  $showtimes = @{}
  foreach ($theater in $theaters) {
    if ($allowed -notcontains [string]$theater.slug) { continue }
    try {
      $showtimes[[string]$theater.id] = @(Invoke-Cinemark "/showtimes?theater=$($theater.id)")
    } catch {
      Write-Host "CINEMARK $($theater.slug) $($_.Exception.Message)"
    }
  }
  $synopses = @{}
  foreach ($movie in $movies) {
    $slug = [string]$movie.slug
    if (-not $slug) { continue }
    try {
      $detail = Invoke-Cinemark "/movies/slug/$([uri]::EscapeDataString($slug))"
      $synopses[$slug] = ([string]$detail.synopsis).Trim()
    } catch {
      $synopses[$slug] = ""
    }
  }
  $trailers = Convert-JsonSafe (Get-TrailersJson)
  $pack = @{
    generatedAt = [DateTime]::UtcNow.ToString("o")
    amba = $amba
    movies = @($movies)
    theaters = @($theaters)
    showtimes = $showtimes
    synopses = $synopses
    trailers = $trailers
  }
  $json = $pack | ConvertTo-Json -Depth 12 -Compress
  $dest = Join-Path $root "publish"
  if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
  New-Item -ItemType Directory -Path $dest | Out-Null
  Copy-Item (Join-Path $root "index.html") $dest
  Copy-Item (Join-Path $root "css") (Join-Path $dest "css") -Recurse
  Copy-Item (Join-Path $root "js") (Join-Path $dest "js") -Recurse
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [IO.File]::WriteAllText((Join-Path $dest "cartelera.json"), $json, $utf8)
  foreach ($vendor in @("devoto", "atlas", "multiplex", "showcase", "cinemacenter", "gaumont")) {
    if (@($amba.$vendor.showtimes).Count -eq 0) { throw "sin funciones de $vendor" }
  }
  if (@($movies).Count -eq 0 -or $showtimes.Count -eq 0) { throw "sin funciones de Cinemark" }
  Write-Host "publicado en $dest ($($json.Length) bytes)"
}

if ($env:CARTELERA_BUILD -eq "1") {
  Get-AmbaJson | Out-Null
  exit 0
}

if ($env:CARTELERA_PUBLISH -eq "1") {
  Export-Cartelera
  exit 0
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
$listener.Start()
Write-Output "Cartelera en $prefix"
$types = @{
  ".html" = "text/html; charset=utf-8"
  ".js" = "text/javascript; charset=utf-8"
  ".css" = "text/css; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
}

while ($listener.IsListening) {
  $context = $listener.GetContext()
  try {
    $path = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath)
    if ($path -eq "/api/amba" -or $path -eq "/api/devoto") {
      $json = Get-AmbaJson
      $bytes = [Text.Encoding]::UTF8.GetBytes($json)
      $context.Response.ContentType = "application/json; charset=utf-8"
      $context.Response.ContentLength64 = $bytes.Length
      $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
      continue
    }
    if ($path -eq "/api/trailers") {
      try {
        $json = Get-TrailersJson
      } catch {
        Write-Host "TRAILERS $($_.Exception.Message)"
        Write-Host $_.ScriptStackTrace
        throw
      }
      $bytes = [Text.Encoding]::UTF8.GetBytes($json)
      $context.Response.ContentType = "application/json; charset=utf-8"
      $context.Response.ContentLength64 = $bytes.Length
      $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
      continue
    }
    if ($path.StartsWith("/api/cinemark")) {
      $rest = $path.Substring("/api/cinemark".Length)
      $target = "https://bff.cinemark.com.ar/api/cinema$rest$($context.Request.Url.Query)"
      $upstream = New-Object System.Net.Http.HttpRequestMessage("GET", $target)
      [void]$upstream.Headers.TryAddWithoutValidation("country", "AR")
      [void]$upstream.Headers.TryAddWithoutValidation("Accept", "application/json")
      $remote = $script:http.SendAsync($upstream).GetAwaiter().GetResult()
      $bytes = $remote.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
      $context.Response.StatusCode = [int]$remote.StatusCode
      $context.Response.ContentType = "application/json; charset=utf-8"
      $context.Response.ContentLength64 = $bytes.Length
      $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
      continue
    }
    if ($path -eq "/") { $path = "/index.html" }
    $relative = $path.TrimStart("/") -replace "/", [IO.Path]::DirectorySeparatorChar
    $full = [IO.Path]::GetFullPath((Join-Path $root $relative))
    $rootFull = [IO.Path]::GetFullPath($root)
    if ($full.StartsWith($rootFull + [IO.Path]::DirectorySeparatorChar) -and (Test-Path $full -PathType Leaf)) {
      $bytes = [IO.File]::ReadAllBytes($full)
      $ext = [IO.Path]::GetExtension($full).ToLower()
      $context.Response.ContentType = $(if ($types.ContainsKey($ext)) { $types[$ext] } else { "application/octet-stream" })
      $context.Response.ContentLength64 = $bytes.Length
      $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
    } else {
      $context.Response.StatusCode = 404
    }
  } catch {
    $context.Response.StatusCode = 500
    $message = [Text.Encoding]::UTF8.GetBytes('{"movies":[],"showtimes":[],"error":true}')
    if (-not $context.Response.ContentType) { $context.Response.ContentType = "application/json; charset=utf-8" }
    try { $context.Response.OutputStream.Write($message, 0, $message.Length) } catch {}
  } finally {
    try { $context.Response.Close() } catch {}
  }
}
