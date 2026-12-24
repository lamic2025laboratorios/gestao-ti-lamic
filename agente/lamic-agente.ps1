<#
  LAMIC - Agente do Inventario TI  (v3.3)
  ---------------------------------------
  Tarefa agendada "LAMIC Agente TI", a cada 1 minuto, como SYSTEM.

  1) DADOS (a cada 5 min) -> Firebase do Inventario
       itAgente/<PC>              situacao atual (CPU, memoria, disco, IP...)
       itAgenteHist/<PC>/<slot>   CPU e memoria p/ grafico de 24h (288 posicoes)

  2) ACOES REMOTAS (confere a cada 15 s)  itAgenteCmd/<PC>/<id>
     SEGURANCA:
       - So executa acoes de uma LISTA FECHADA escrita aqui dentro
         (reiniciar, desligar, cancelar, spooler, limpar temp, mensagem,
         atualizar). Nunca executa comando livre vindo do banco.
       - Cada acao vem ASSINADA (ECDSA P-256) com a chave PRIVADA da unidade,
         que so abre com a senha de acoes daquela unidade (no sistema).
       - Este PC guarda so a chave PUBLICA da unidade (chave-publica.txt):
         ela confere assinaturas mas NAO consegue criar uma. Copiar esse
         arquivo nao da poder nenhum a ninguem.
       - Cada acao vale UMA vez e expira em 10 minutos (anti-repeticao).
       - O resultado volta pro banco e fica no log do sistema.

  Teste sem enviar nada:  powershell -ExecutionPolicy Bypass -File lamic-agente.ps1 -Teste
#>
param([switch]$Teste)

$ErrorActionPreference = 'SilentlyContinue'
$FIREBASE = 'https://lamicdadostiinventario-default-rtdb.firebaseio.com'
$VERSAO   = '3.3'
$PASTA    = "$env:ProgramData\LamicAgente"
$ACOES_VALIDADE_MIN = 10

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$utf8  = New-Object System.Text.UTF8Encoding $false
$chave = ($env:COMPUTERNAME -replace '[\.\#\$\[\]\/]', '_').ToUpper()

function Arred($v, $casas) { if ($null -eq $v) { return $null } return [math]::Round([double]$v, $casas) }
function DataIso($d) { if ($null -eq $d) { return $null } return ([datetime]$d).ToUniversalTime().ToString('o') }

# Servicos que, parados, quebram o atendimento no guiche. O spooler e o motivo
# de metade dos chamados de impressao; os outros entram pelo mesmo caminho.
# Para acompanhar mais um servico, basta acrescentar aqui.
$SERVICOS_VIGIADOS = @(
    @{ nome = 'Spooler';            rotulo = 'Spooler de Impressao' }
    @{ nome = 'AnyDesk';            rotulo = 'AnyDesk' }
    @{ nome = 'Dnscache';           rotulo = 'Cliente DNS' }
    @{ nome = 'LanmanWorkstation';  rotulo = 'Rede / compartilhamentos' }
)

# Troca de versao do agente.
# ---------------------------------------------------------------------
# O estado fica num arquivo local, nao no banco, por dois motivos: o envio
# e um PUT que reescreve o registro inteiro (o que fosse gravado no envio
# anterior se perderia), e assim nao custa uma leitura extra a cada ciclo.
# Arquivo com UMA linha: "versao marcada|versao anterior|quando trocou".
# Uma linha so, e nao tres, de proposito: numa instalacao nova a versao
# anterior e vazia, e Set-Content com um array @(x, $null, y) DESCARTA o
# elemento nulo e grava duas linhas. Na leitura seguinte a data cairia na
# posicao da versao anterior e o sistema avisaria "atualizado da versao
# 2026-11-03T...". Com split num texto unico, o campo vazio continua vazio.
# Instalacao nova NAO conta como atualizacao: fica sem "anterior", e o
# sistema so avisa quando houve de fato uma troca.
#
# $Commit separa ler de gravar: em -Teste a funcao so le, senao um teste
# consumiria a troca em silencio (gravaria o arquivo e registraria o log)
# e o envio de verdade nunca mais avisaria nada.
function Estado-Versao([switch]$Commit) {
    $arq = "$PASTA\versao-estado.txt"
    $marcada = ''; $anterior = ''; $quando = ''
    if (Test-Path $arq) {
        $txt = (Get-Content $arq -Raw -ErrorAction SilentlyContinue)
        if ($txt) {
            $p = ([string]$txt).Trim() -split '\|'
            if ($p.Count -gt 0) { $marcada  = $p[0].Trim() }
            if ($p.Count -gt 1) { $anterior = $p[1].Trim() }
            if ($p.Count -gt 2) { $quando   = $p[2].Trim() }
        }
    } else {
        # Arquivo de estado ainda nao existe. Ou e um PC novo, ou e um PC que
        # rodava uma versao anterior a 3.3 (quando este controle nasceu). Sem
        # distinguir os dois, a PRIMEIRA atualizacao passaria batida - logo a
        # que o TI quer ver acontecer. O que o PC reportou da ultima vez esta
        # no banco, entao a versao anterior sai de la. Uma leitura so na vida
        # do PC: no ciclo seguinte o arquivo ja existe.
        try {
            # Cuidado: quando o caminho nao existe, o Firebase responde "null"
            # puro e o Invoke-RestMethod do PS 5.1 devolve isso como a STRING
            # 'null', que e truthy. Sem este filtro, um PC sem registro
            # anterior anunciaria "atualizado da versao null".
            $remota = Firebase 'Get' "itAgente/$chave/versao" $null
            $remota = ([string]$remota).Trim()
            if ($remota -and $remota -ne 'null') { $marcada = $remota }
        } catch {}
    }
    if ($marcada -ne $VERSAO) {
        $anterior = $marcada                 # vazio na primeira instalacao
        $quando   = DataIso (Get-Date)
        if ($Commit) {
            # O log vai ANTES de marcar o arquivo: se a rede estiver fora, o
            # arquivo nao e marcado e a proxima rodada tenta de novo. Marcar
            # primeiro gastaria a troca e o log se perderia pra sempre.
            $ok = $true
            if ($anterior) { $ok = Registrar-Atualizacao $anterior $quando }
            if ($ok) { Set-Content -Path $arq -Value "$VERSAO|$anterior|$quando" -Encoding UTF8 -ErrorAction SilentlyContinue }
        }
    }
    if (-not $anterior) { return @{ anterior = $null; quando = $null } }
    return @{ anterior = $anterior; quando = $quando }
}

# Log de acao no itLogs, no mesmo formato do registrarLog() do sistema
# (chave propria "l<ms><3 digitos>", ordenacao pela data). Quem grava e o
# PC, entao o "user" e o proprio agente. tipo 'acao' faz aparecer tanto nos
# Logs de atividade quanto na aba Alertas > Acoes; equipCode = hostname e o
# que liga o log ao guiche certo.
function Registrar-Atualizacao($anterior, $quando) {
    $k = 'l' + [string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + ([string](Get-Random -Minimum 100 -Maximum 999))
    $log = [ordered]@{
        ts        = $quando
        user      = 'agente'
        admin     = $false
        equipCode = $chave
        tipo      = 'acao'
        acao      = "Agente atualizado: v$anterior para v$VERSAO"
        detalhe   = "Atualizado em " + ([datetime]$quando).ToLocalTime().ToString('dd/MM/yyyy HH:mm:ss')
        unitId    = $null
    }
    try { Firebase 'Put' "itLogs/$k" $log | Out-Null; return $true } catch { return $false }
}

# Nome do servico que caiu, a partir do evento 7031/7034 do Service Control
# Manager. A 1a propriedade do evento e o nome de exibicao do servico.
function Nome-Servico($e) {
    $n = ''
    if ($e.Properties.Count -gt 0) { $n = [string]$e.Properties[0].Value }
    if (-not $n) { $n = 'um servico' }
    return "$n parou sozinho"
}
function Registrar($texto) { Add-Content -Path "$PASTA\agente.log" -Value ((Get-Date).ToString('dd/MM/yyyy HH:mm:ss') + '  ' + $texto) }

function Firebase($metodo, $caminho, $obj) {
    $args2 = @{ Uri = "$FIREBASE/$caminho.json"; Method = $metodo; TimeoutSec = 20 }
    if ($null -ne $obj) {
        $args2.ContentType = 'application/json; charset=utf-8'
        $args2.Body = $utf8.GetBytes(($obj | ConvertTo-Json -Depth 6 -Compress))
    }
    return Invoke-RestMethod @args2
}

# =========================== 1. DADOS DO PC ===========================
function Coletar-Dados {
    $agora = Get-Date
    $ver   = Estado-Versao          # so leitura aqui; quem commita e Enviar-Dados
    $os    = Get-CimInstance Win32_OperatingSystem
    $cs    = Get-CimInstance Win32_ComputerSystem
    $bios  = Get-CimInstance Win32_BIOS

    $cpu = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
    $memPct = $null
    if ($os.TotalVisibleMemorySize -gt 0) {
        $memPct = Arred ((1 - ($os.FreePhysicalMemory / $os.TotalVisibleMemorySize)) * 100) 0
    }

    $discos = @()
    foreach ($d in (Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3")) {
        if ($d.Size -gt 0) {
            $discos += [ordered]@{
                letra   = $d.DeviceID
                totalGB = Arred ($d.Size / 1GB) 0
                livreGB = Arred ($d.FreeSpace / 1GB) 0
                usoPct  = Arred ((1 - ($d.FreeSpace / $d.Size)) * 100) 0
            }
        }
    }

    $ipv4 = $null; $mac = $null
    $cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
    if ($cfg) {
        $ipv4 = ($cfg.IPv4Address | Select-Object -First 1).IPAddress
        $mac  = ($cfg.NetAdapter.MacAddress -replace '-', ':').ToUpper()
    }

    $anydeskId = $null
    foreach ($arq in @("$env:ProgramData\AnyDesk\system.conf", "$env:ProgramData\AnyDesk\ad_svc\system.conf")) {
        if (Test-Path $arq) {
            $linha = Select-String -Path $arq -Pattern '^ad\.anynet\.id=(\d+)' | Select-Object -First 1
            if ($linha) { $anydeskId = $linha.Matches[0].Groups[1].Value; break }
        }
    }

    # Windows ativado? (consulta lenta: 1x por hora)
    $ativadoArq = "$PASTA\ativacao.txt"
    $ativado = $null
    if ((Test-Path $ativadoArq) -and ((Get-Item $ativadoArq).LastWriteTime -gt $agora.AddHours(-1))) {
        $ativado = ((Get-Content $ativadoArq -Raw).Trim() -eq '1')
    } else {
        $lic = Get-CimInstance SoftwareLicensingProduct -Filter "PartialProductKey IS NOT NULL AND Name LIKE 'Windows%'" | Select-Object -First 1
        if ($lic) {
            $ativado = ($lic.LicenseStatus -eq 1)
            Set-Content -Path $ativadoArq -Value $(if ($ativado) { '1' } else { '0' })
        }
    }

    # Dispositivos com problema de driver (Gerenciador de Dispositivos com "!")
    # 22 = desativado de proposito, 45 = desconectado: esses nao sao problema
    $drivers = @()
    foreach ($dev in (Get-CimInstance Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -and $_.ConfigManagerErrorCode -notin 0, 22, 45 } | Select-Object -First 10)) {
        $drivers += [ordered]@{ nome = [string]$dev.Name; codigo = [int]$dev.ConfigManagerErrorCode }
    }

    # Estado atual dos servicos vigiados. So interessa o que esta configurado
    # para subir sozinho (Automatic): servico em Manual parado e o normal dele,
    # nao e problema. Servico que nem existe no PC e simplesmente ignorado.
    $servicos = @()
    foreach ($sv in $SERVICOS_VIGIADOS) {
        $s = Get-Service -Name $sv.nome -ErrorAction SilentlyContinue
        if (-not $s) { continue }
        $modo = (Get-CimInstance Win32_Service -Filter "Name='$($sv.nome)'" -ErrorAction SilentlyContinue).StartMode
        $servicos += [ordered]@{
            nome   = $sv.nome
            rotulo = $sv.rotulo
            status = [string]$s.Status      # Running / Stopped / ...
            modo   = [string]$modo          # Auto / Manual / Disabled
        }
    }

    # Eventos do Windows dos ultimos 7 dias:
    #   1001 (BugCheck)   = tela azul (ou LiveKernelEvent = tela preta)
    #   4101 (Display)    = driver de video travou e voltou -> tela preta/piscada
    #   41 / 6008         = desligou/reiniciou sem aviso
    #   1074 (User32)     = reinicio/desligamento pedido, com o motivo e quem pediu
    #   7031 / 7034 (SCM) = um servico caiu sozinho (spooler de impressao e cia)
    $eventos = @()
    $evs = Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 41, 6008, 1001, 1074, 4101, 7031, 7034; StartTime = $agora.AddDays(-7) } -MaxEvents 60 -ErrorAction SilentlyContinue
    foreach ($e in $evs) {
        $item = $null
        switch ($e.Id) {
            1001 {
                if ($e.ProviderName -match 'WER-SystemErrorReporting|BugCheck') {
                    $msg = [string]$e.Message
                    if ($msg -match 'LiveKernelEvent') {
                        # LiveKernelEvent: o Windows nao caiu, mas algo (quase sempre
                        # o video, codigo 141/117) travou -> e o que o usuario ve como
                        # "tela preta". Codigo aqui e decimal, nao 0x.
                        $cod = ([regex]::Match($msg, 'LiveKernelEvent[^0-9]{0,20}([0-9a-fA-F]{2,4})')).Groups[1].Value
                        $item = [ordered]@{ tipo = 'telapreta'; quando = DataIso $e.TimeCreated; detalhe = $(if ($cod) { "LiveKernelEvent codigo $cod" } else { 'LiveKernelEvent (travamento sem tela azul)' }) }
                    } else {
                        $cod = ([regex]::Match($msg, '0x[0-9A-Fa-f]{8}')).Value
                        $item = [ordered]@{ tipo = 'telaazul'; quando = DataIso $e.TimeCreated; detalhe = $(if ($cod) { "codigo $cod" } else { 'parada inesperada do Windows' }) }
                    }
                }
            }
            4101 {
                # "Display driver <x> stopped responding and has successfully recovered"
                # O nome do driver e a palavra logo antes de "stopped responding"
                # (en) ou "parou de responder" (pt-BR). Casar pelo verbo, e nao
                # depois de "driver", porque em pt-BR vem "driver de video <nome>".
                $drv = ([regex]::Match([string]$e.Message, '(\S+)\s+(?:stopped responding|parou de responder)')).Groups[1].Value
                $item = [ordered]@{ tipo = 'telapreta'; quando = DataIso $e.TimeCreated; detalhe = $(if ($drv) { "driver de video $drv travou e se recuperou" } else { 'driver de video travou e se recuperou' }) }
            }
            41   { $item = [ordered]@{ tipo = 'inesperado'; quando = DataIso $e.TimeCreated; detalhe = 'desligou ou reiniciou sem aviso (queda de energia ou travamento)' } }
            6008 { $item = [ordered]@{ tipo = 'inesperado'; quando = DataIso $e.TimeCreated; detalhe = 'o desligamento anterior foi inesperado' } }
            7031 { $item = [ordered]@{ tipo = 'servico'; quando = DataIso $e.TimeCreated; detalhe = Nome-Servico $e } }
            7034 { $item = [ordered]@{ tipo = 'servico'; quando = DataIso $e.TimeCreated; detalhe = Nome-Servico $e } }
            1074 {
                $p = $e.Properties
                $processo = if ($p.Count -gt 0) { Split-Path ([string]$p[0].Value) -Leaf } else { '' }
                $motivo   = if ($p.Count -gt 2) { [string]$p[2].Value } else { '' }
                $tipoDesl = if ($p.Count -gt 4) { [string]$p[4].Value } else { '' }
                $coment   = if ($p.Count -gt 5) { [string]$p[5].Value } else { '' }
                $usuario  = if ($p.Count -gt 6) { [string]$p[6].Value } else { '' }
                $txt = (@($tipoDesl, $motivo, $coment, $(if ($processo) { "por $processo" }), $(if ($usuario) { "($usuario)" })) | Where-Object { $_ }) -join ' - '
                $item = [ordered]@{ tipo = 'reinicio'; quando = DataIso $e.TimeCreated; detalhe = $txt }
            }
        }
        if ($item) {
            if ($item.detalhe.Length -gt 200) { $item.detalhe = $item.detalhe.Substring(0, 200) }
            $eventos += $item
        }
        if ($eventos.Count -ge 15) { break }
    }

    return [ordered]@{
        hostname       = $env:COMPUTERNAME
        visto          = DataIso $agora
        versao         = $VERSAO
        versaoAnterior = $ver.anterior                   # null se nunca houve troca
        atualizadoEm   = $ver.quando                     # quando a troca foi detectada
        acoes          = [bool](Ler-CodigoPublico)       # aceita acoes remotas?
        acoesCodigo    = (Ler-CodigoPublico)             # chave PUBLICA instalada (o sistema confere se e a da unidade)
        usuario        = $cs.UserName
        fabricante     = $cs.Manufacturer
        modelo         = $cs.Model
        serialBios     = $bios.SerialNumber
        so             = $os.Caption
        soVersao       = $os.Version
        instaladoEm    = DataIso $os.InstallDate
        ligadoDesde    = DataIso $os.LastBootUpTime
        windowsAtivado = $ativado
        cpuPct         = Arred $cpu 0
        memPct         = $memPct
        memTotalGB     = Arred ($os.TotalVisibleMemorySize / 1MB) 1
        memLivreGB     = Arred ($os.FreePhysicalMemory / 1MB) 1
        discos         = $discos
        ipv4           = $ipv4
        mac            = $mac
        anydeskId      = $anydeskId
        drivers        = $drivers
        servicos       = $servicos
        eventos        = $eventos
    }
}

function Enviar-Dados {
    # Confirma a troca de versao (grava o log e marca o arquivo) antes de
    # montar o payload, pra que os dois contem a mesma coisa.
    $null = Estado-Versao -Commit
    $dados = Coletar-Dados
    try {
        Firebase 'Put' "itAgente/$chave" $dados | Out-Null
        $slot = [int][math]::Floor((Get-Date).ToUniversalTime().TimeOfDay.TotalMinutes / 5)
        Firebase 'Put' "itAgenteHist/$chave/$slot" ([ordered]@{ t = $dados.visto; c = $dados.cpuPct; m = $dados.memPct }) | Out-Null
        Set-Content -Path "$PASTA\ultimo-envio.txt" -Value ("OK " + (Get-Date).ToString('dd/MM/yyyy HH:mm:ss'))
    } catch {
        Set-Content -Path "$PASTA\ultimo-envio.txt" -Value ("ERRO " + (Get-Date).ToString('dd/MM/yyyy HH:mm:ss') + " - " + $_.Exception.Message)
    }
}

# =========================== 2. ACOES REMOTAS ===========================
# base64url (sem =) -> bytes
function De-Base64Url([string]$s) {
    $b = $s.Replace('-', '+').Replace('_', '/')
    switch ($b.Length % 4) { 2 { $b += '==' } 3 { $b += '=' } }
    return [Convert]::FromBase64String($b)
}

# Codigo de instalacao da unidade: "LAMIC1-" + base64url(X || Y) da chave publica P-256
function Ler-CodigoPublico {
    $arq = "$PASTA\chave-publica.txt"
    if (-not (Test-Path $arq)) { return $null }
    $cod = (Get-Content $arq -Raw).Trim()
    if ($cod -notmatch '^LAMIC1-[A-Za-z0-9_-]{86}$') { return $null }
    return $cod
}

# Objeto que confere assinaturas com a chave publica da unidade (null = sem chave)
function Ler-Verificador {
    $cod = Ler-CodigoPublico
    if (-not $cod) { return $null }
    $xy = De-Base64Url $cod.Substring(7)
    if ($xy.Length -ne 64) { return $null }
    $ponto = New-Object System.Security.Cryptography.ECPoint
    $ponto.X = $xy[0..31]; $ponto.Y = $xy[32..63]
    $par = New-Object System.Security.Cryptography.ECParameters
    $par.Curve = [System.Security.Cryptography.ECCurve+NamedCurves]::nistP256
    $par.Q = $ponto
    return [System.Security.Cryptography.ECDsa]::Create($par)
}

# Assinatura (base64, 64 bytes r||s) confere com o texto?
function Assinatura-Valida($verificador, [string]$texto, [string]$assinatura) {
    try {
        $sig = [Convert]::FromBase64String($assinatura)
        if ($sig.Length -ne 64) { return $false }
        return $verificador.VerifyData($utf8.GetBytes($texto), $sig, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
    } catch { return $false }
}

function Ja-Executado($id) {
    $arq = "$PASTA\executados.txt"
    if (-not (Test-Path $arq)) { return $false }
    return [bool](Select-String -Path $arq -Pattern ('^' + [regex]::Escape($id) + '$') -Quiet)
}
function Marcar-Executado($id) {
    $arq = "$PASTA\executados.txt"
    Add-Content -Path $arq -Value $id
    $linhas = Get-Content $arq
    if ($linhas.Count -gt 500) { $linhas | Select-Object -Last 300 | Set-Content $arq }
}

# A LISTA FECHADA - nada fora daqui roda
# ----------------------- AUTOATUALIZACAO -----------------------
# Disparada pela acao assinada 'atualizar_agente'. O param chega como
# "<versao>|<sha256 do script>" e esse texto JA FAZ PARTE do que foi
# assinado com a chave privada da unidade (ver Checar-Acoes) - ou seja,
# o hash e confiavel sem precisar de mecanismo de assinatura novo.
#
# Por isso o script pode viajar pelo banco aberto, em base64: adulterar o
# conteudo quebra o SHA-256 e nada e trocado. Quem nao tem a senha de
# acoes nao assina a acao, logo nao faz codigo novo rodar neste PC - a
# mesma garantia que vale para reiniciar ou desligar.
#
# Antes de trocar, o script novo tem que: parsear, RODAR em -Teste num
# processo separado e se identificar com a versao esperada. Um agente
# quebrado nao se atualiza mais nem reporta nada, entao a validacao
# acontece ANTES da troca, nao depois.
function Atualizar-Agente($param) {
    $p = ([string]$param).Trim() -split '\|'
    if ($p.Count -lt 2) { throw 'Parametro invalido (esperado versao|sha256)' }
    $versaoNova  = $p[0].Trim()
    $shaEsperado = $p[1].Trim().ToLower()
    if ($versaoNova -notmatch '^[0-9]{1,3}\.[0-9]{1,3}$') { throw "Versao invalida: $versaoNova" }
    if ($shaEsperado -notmatch '^[0-9a-f]{64}$') { throw 'Hash invalido' }
    # Nunca para tras: impede reaplicar uma versao antiga com falha conhecida
    if ([version]$versaoNova -le [version]$VERSAO) { throw "Versao $versaoNova nao e mais nova que a instalada ($VERSAO)" }

    $no = $versaoNova -replace '\.', '_'
    $reg = Firebase 'Get' "itAgenteScript/$no" $null
    if (-not $reg -or -not $reg.b64) { throw "Script da versao $versaoNova nao esta publicado no banco" }
    $bytes = [Convert]::FromBase64String([string]$reg.b64)
    if ($bytes.Length -lt 5000) { throw "Script recebido e pequeno demais ($($bytes.Length) bytes)" }

    # Confere com o hash ASSINADO, nao com o que veio junto do conteudo
    $sha  = [Security.Cryptography.SHA256]::Create()
    $calc = (($sha.ComputeHash($bytes)) | ForEach-Object { $_.ToString('x2') }) -join ''
    if ($calc -ne $shaEsperado) { throw 'Conteudo nao confere com o hash assinado - atualizacao recusada' }

    $novo = "$PASTA\lamic-agente.novo.ps1"
    [IO.File]::WriteAllBytes($novo, $bytes)
    try {
        $err = $null
        $null = [System.Management.Automation.PSParser]::Tokenize([IO.File]::ReadAllText($novo), [ref]$err)
        if ($err.Count) { throw "Script novo tem erro de sintaxe (linha $($err[0].Token.StartLine))" }

        # Roda o script novo em -Teste (so coleta e imprime: nao envia nada
        # nem grava estado). System.Diagnostics.Process em vez de
        # Start-Process porque -PassThru sem -Wait deixa o ExitCode VAZIO, e
        # -Wait nao aceita timeout - script travado penduraria o agente.
        # Aqui da os dois: codigo de saida confiavel E limite de tempo.
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName  = 'powershell.exe'
        $psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$novo`" -Teste"
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError  = $true
        $psi.CreateNoWindow = $true
        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        $null = $proc.Start()
        # Leitura assincrona ANTES do wait: se o buffer do pipe enchesse com o
        # processo parado esperando escrever, os dois travariam um ao outro.
        $tOut = $proc.StandardOutput.ReadToEndAsync()
        $null = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(120000)) { try { $proc.Kill() } catch {}; throw 'Script novo travou no teste (120s)' }
        if ($proc.ExitCode -ne 0) { throw "Script novo falhou no teste (codigo $($proc.ExitCode))" }

        # A saida tem que ser JSON e se declarar a versao que prometeu ser
        $txt = [string]$tOut.Result
        $ini = $txt.IndexOf('{')
        if ($ini -lt 0) { throw 'Script novo nao produziu dados no teste' }
        $j = $txt.Substring($ini) | ConvertFrom-Json
        if ([string]$j.versao -ne $versaoNova) { throw "Script novo se identifica como v$($j.versao), esperado v$versaoNova" }
    } catch {
        Remove-Item $novo -Force -ErrorAction SilentlyContinue
        throw $_.Exception.Message
    }

    # Guarda o atual (volta na mao por AnyDesk se precisar) e troca.
    # Trocar com o agente rodando e seguro: a tarefa sobe um processo novo a
    # cada minuto e esta instancia ja tem o proprio codigo em memoria.
    Copy-Item "$PASTA\lamic-agente.ps1" "$PASTA\lamic-agente.anterior.ps1" -Force -ErrorAction SilentlyContinue
    Move-Item $novo "$PASTA\lamic-agente.ps1" -Force
    return "Agente atualizado: v$VERSAO para v$versaoNova (entra no ar no proximo minuto)"
}

function Executar-Acao($acao, $param) {
    switch ($acao) {
        'reiniciar' {
            & shutdown.exe /r /t 60 /c "O TI vai REINICIAR este computador em 1 minuto. Salve o que estiver fazendo." | Out-Null
            return 'Reinicio agendado para daqui 1 minuto'
        }
        'desligar' {
            & shutdown.exe /s /t 60 /c "O TI vai DESLIGAR este computador em 1 minuto. Salve o que estiver fazendo." | Out-Null
            return 'Desligamento agendado para daqui 1 minuto'
        }
        'cancelar' {
            & shutdown.exe /a | Out-Null
            return 'Reinicio/desligamento cancelado'
        }
        'spooler' {
            Stop-Service -Name Spooler -Force -ErrorAction Stop
            Remove-Item "$env:SystemRoot\System32\spool\PRINTERS\*" -Force -Recurse -ErrorAction SilentlyContinue
            Start-Service -Name Spooler -ErrorAction Stop
            return 'Spooler reiniciado e fila de impressao limpa'
        }
        'limpar_temp' {
            $antes = (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'").FreeSpace
            $pastas = @("$env:SystemRoot\Temp") + (Get-ChildItem 'C:\Users' -Directory | ForEach-Object { Join-Path $_.FullName 'AppData\Local\Temp' })
            foreach ($p in $pastas) {
                if (Test-Path $p) {
                    Get-ChildItem $p -Force -ErrorAction SilentlyContinue |
                        Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-1) } |
                        Remove-Item -Force -Recurse -ErrorAction SilentlyContinue
                }
            }
            $depois = (Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'").FreeSpace
            return ('Temporarios limpos: ' + [math]::Round(($depois - $antes) / 1MB, 0) + ' MB liberados')
        }
        'mensagem' {
            $texto = ($param -replace '[\x00-\x1F]', ' ').Trim()
            if ($texto.Length -gt 250) { $texto = $texto.Substring(0, 250) }
            if (-not $texto) { throw 'Mensagem vazia' }
            $msgExe = "$env:SystemRoot\System32\msg.exe"
            if (-not (Test-Path $msgExe)) { throw 'msg.exe nao existe neste Windows (edicao Home)' }
            & $msgExe '*' '/TIME:600' $texto
            return 'Mensagem exibida na tela'
        }
        'atualizar' {
            Enviar-Dados
            return 'Dados atualizados'
        }
        'atualizar_agente' { return Atualizar-Agente $param }
        default { throw "Acao desconhecida: $acao" }
    }
}

function Responder($id, $status, $resultado) {
    Firebase 'Patch' "itAgenteCmd/$chave/$id" ([ordered]@{
        status = $status; resultado = $resultado; executadoEm = DataIso (Get-Date)
    }) | Out-Null
}

function Checar-Acoes {
    $cmds = $null
    try { $cmds = Firebase 'Get' "itAgenteCmd/$chave" $null } catch { return }
    if (-not $cmds) { return }
    $verificador = Ler-Verificador
    $agoraUtc = (Get-Date).ToUniversalTime()

    foreach ($p in $cmds.PSObject.Properties) {
        $id = $p.Name; $c = $p.Value
        if (-not $c) { continue }

        # Limpeza: acao ja respondida ha mais de 30 dias sai do banco (historico do sistema)
        if ($c.status -ne 'pendente') {
            $quando = $null
            try { $quando = ([datetime]::Parse($c.criado)).ToUniversalTime() } catch {}
            if ($quando -and $quando -lt $agoraUtc.AddDays(-30)) { try { Firebase 'Delete' "itAgenteCmd/$chave/$id" $null | Out-Null } catch {} }
            continue
        }
        if ($id -notmatch '^[A-Za-z0-9_-]{6,40}$') { continue }
        if (Ja-Executado $id) { Responder $id 'rejeitado' 'Acao repetida (ja executada antes)'; continue }

        if (-not $verificador) { Responder $id 'rejeitado' 'Este PC nao tem a chave da unidade instalada (chave-publica.txt)'; Marcar-Executado $id; continue }

        # Validade: criada ha no maximo 10 min (e nao "no futuro")
        $criado = $null
        try { $criado = ([datetime]::Parse($c.criado)).ToUniversalTime() } catch {}
        if (-not $criado -or $criado -lt $agoraUtc.AddMinutes(-$ACOES_VALIDADE_MIN) -or $criado -gt $agoraUtc.AddMinutes(5)) {
            Responder $id 'rejeitado' 'Acao expirada (mais de 10 min) ou relogio do PC errado'; Marcar-Executado $id; continue
        }

        # Assinatura: mesmo texto que o sistema assinou
        $param = [string]$c.param
        $texto = "v2|$chave|$id|$($c.acao)|$param|$($c.criado)|$($c.nonce)"
        if (-not (Assinatura-Valida $verificador $texto ([string]$c.assinatura))) {
            Responder $id 'rejeitado' 'Assinatura invalida (chave de outra unidade ou acao adulterada)'
            Marcar-Executado $id
            Registrar "REJEITADO $id $($c.acao) - assinatura invalida"
            continue
        }

        Marcar-Executado $id   # antes de executar: se reiniciar, nao repete
        try {
            $res = Executar-Acao ([string]$c.acao) $param
            Responder $id 'ok' $res
            Registrar "OK $id $($c.acao) por $($c.por) - $res"
        } catch {
            Responder $id 'erro' $_.Exception.Message
            Registrar "ERRO $id $($c.acao) - $($_.Exception.Message)"
        }
    }
}

# =========================== EXECUCAO ===========================
if ($Teste) {
    Write-Output "Chave: itAgente/$chave   (acoes remotas: $([bool](Ler-CodigoPublico)))"
    Coletar-Dados | ConvertTo-Json -Depth 5
    exit 0
}

if (-not (Test-Path $PASTA)) { New-Item -ItemType Directory -Path $PASTA | Out-Null }

# Dados: a cada 5 min (a tarefa roda de 1 em 1 min). Mas se acontecer algo
# CRITICO (tela azul, desligamento inesperado) ou o PC tiver acabado de ligar
# depois de uma queda, envia NA HORA (no proximo minuto) em vez de esperar.
$ultimo = "$PASTA\ultimo-envio.txt"
$deVez = (-not (Test-Path $ultimo)) -or ((Get-Item $ultimo).LastWriteTime -lt (Get-Date).AddMinutes(-4.5))
if (-not $deVez) {
    $refSend = (Get-Item $ultimo).LastWriteTime
    try {
        # PC ligou ha menos de 6 min? (reinicio pos-queda) -> reporta ja
        $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
        if ($boot -and $boot -gt (Get-Date).AddMinutes(-6) -and $boot -gt $refSend) { $deVez = $true }
    } catch {}
    if (-not $deVez) {
        # Evento critico novo? tela azul/preta (1001), video travado (4101),
        # queda (41), desligamento anormal (6008), servico caido (7031/7034).
        # Assim o problema aparece no sistema no minuto seguinte, nao em 5.
        $critico = Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 41, 6008, 1001, 4101, 7031, 7034; StartTime = $refSend } -MaxEvents 1 -ErrorAction SilentlyContinue
        if ($critico) { $deVez = $true }
    }
}
if ($deVez) { Enviar-Dados }

# Acoes: confere 4 vezes neste minuto (a cada 15 s)
for ($i = 0; $i -lt 4; $i++) {
    Checar-Acoes
    if ($i -lt 3) { Start-Sleep -Seconds 15 }
}
