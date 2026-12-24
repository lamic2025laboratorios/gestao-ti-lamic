<#
  LAMIC - Instalador do Agente do Inventario TI (chamado pelo instalar.bat)

  O agente precisa do CODIGO DE INSTALACAO da unidade (a chave PUBLICA),
  gerado no sistema: Inventario > unidade > Gerenciar > Senha de acoes.
  O codigo NAO e segredo: ele so confere assinaturas, nao cria nenhuma.

  Como informar o codigo:
    - arquivo chave-publica.txt na mesma pasta deste instalador
      (baixado pelo sistema) -> instala sem perguntar nada; ou
    - colar o codigo quando o instalador pedir.
  Sem codigo: o PC envia os dados normalmente, mas RECUSA acoes remotas.

  Instalacao em massa: uma pasta "agente" por UNIDADE, cada uma com o
  chave-publica.txt daquela unidade.

  CONTA DO AGENTE (desde a v4.0, obrigatoria): o banco so aceita quem entra
  com login. O arquivo conta-agente.txt (mesmo para todas as unidades) e
  baixado no sistema: Inventario > unidade > Instalador de agente. Ele vai
  para a pasta protegida do PC e o agente entra com ele.
    - conta-agente.txt na mesma pasta deste instalador -> usa sem perguntar;
    - sem o arquivo, o instalador pede para colar a linha "LAMICA-...".
  Essa conta so mexe nos dados do agente (regras do banco).
#>
param([switch]$Silencioso)

$ErrorActionPreference = 'Stop'
$ORIGEM = Split-Path -Parent $MyInvocation.MyCommand.Path
$PASTA  = "$env:ProgramData\LamicAgente"
$TAREFA = 'LAMIC Agente TI'
$FORMATO = '^LAMIC1-[A-Za-z0-9_-]{86}$'
$FORMATO_CONTA = '^LAMICA-[A-Za-z0-9_-]{20,}$'

# Pasta que so SYSTEM (S-1-5-18) e Administradores (S-1-5-32-544) acessam;
# tudo dentro herda isso (ninguem sem admin troca a chave publica do PC)
function Proteger-Pasta($pasta) {
    & icacls.exe $pasta /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if (Get-ChildItem $pasta -Force) { & icacls.exe "$pasta\*" /reset /T /Q | Out-Null }
}

function Pedir-Codigo {
    Write-Host ''
    Write-Host ' Codigo de instalacao da UNIDADE deste PC'
    Write-Host ' (sistema: Inventario > unidade > Gerenciar > Senha de acoes > Codigo de instalacao)'
    Write-Host ' Enter vazio = instalar SEM acoes remotas.'
    for ($t = 0; $t -lt 3; $t++) {
        $cod = (Read-Host ' Codigo').Trim()
        if (-not $cod) { return $null }
        if ($cod -match $FORMATO) { return $cod }
        Write-Host ' Codigo invalido: deve comecar com LAMIC1- (copie inteiro, sem espacos).' -ForegroundColor Yellow
    }
    throw 'Codigo de instalacao nao informado corretamente.'
}

function Pedir-Conta {
    Write-Host ''
    Write-Host ' Conta do agente (sistema: Inventario > unidade > Instalador de agente > Baixar conta-agente.txt)'
    Write-Host ' Abra o conta-agente.txt e cole a linha inteira (comeca com LAMICA-).'
    for ($t = 0; $t -lt 3; $t++) {
        $cod = (Read-Host ' Conta').Trim()
        if ($cod -match $FORMATO_CONTA) { return $cod }
        Write-Host ' Conta invalida: deve comecar com LAMICA- (copie a linha inteira, sem espacos).' -ForegroundColor Yellow
    }
    throw 'Conta do agente nao informada: sem ela o PC nao consegue enviar nada ao banco.'
}

try {
    Write-Host ''
    Write-Host ' Instalando o Agente do Inventario TI...'
    if (-not (Test-Path $PASTA)) { New-Item -ItemType Directory -Path $PASTA | Out-Null }
    Proteger-Pasta $PASTA
    Copy-Item "$ORIGEM\lamic-agente.ps1" "$PASTA\lamic-agente.ps1" -Force
    Remove-Item "$PASTA\chave.dat" -Force -ErrorAction SilentlyContinue   # formato antigo (senha), nao usado mais

    # Chave publica da unidade
    $codigo = $null
    if (Test-Path "$ORIGEM\chave-publica.txt") {
        $codigo = (Get-Content "$ORIGEM\chave-publica.txt" -Raw).Trim()
        if ($codigo -notmatch $FORMATO) { throw 'chave-publica.txt da pasta do instalador esta invalido.' }
        Write-Host ' Codigo da unidade: lido do chave-publica.txt da pasta.'
    } elseif (-not $Silencioso) {
        $codigo = Pedir-Codigo
    }
    if ($codigo) { Set-Content -Path "$PASTA\chave-publica.txt" -Value $codigo -NoNewline }
    elseif (-not (Test-Path "$PASTA\chave-publica.txt")) { Write-Host ' Sem codigo: este PC NAO vai aceitar acoes remotas.' -ForegroundColor Yellow }

    # Conta do agente (obrigatoria): da pasta do instalador, a ja instalada
    # (reinstalacao/atualizacao) ou colada aqui
    $conta = $null
    if (Test-Path "$ORIGEM\conta-agente.txt") {
        $conta = (Get-Content "$ORIGEM\conta-agente.txt" -Raw).Trim()
        if ($conta -notmatch $FORMATO_CONTA) { throw 'conta-agente.txt da pasta do instalador esta invalido.' }
        Write-Host ' Conta do agente: lida do conta-agente.txt da pasta.'
    } elseif (Test-Path "$PASTA\conta-agente.txt") {
        Write-Host ' Conta do agente: mantida a que ja estava neste PC.'
    } elseif (-not $Silencioso) {
        $conta = Pedir-Conta
    } else {
        throw 'Falta o conta-agente.txt na pasta do instalador.'
    }
    if ($conta) {
        Set-Content -Path "$PASTA\conta-agente.txt" -Value $conta -NoNewline
        Remove-Item "$PASTA\sessao.json" -Force -ErrorAction SilentlyContinue   # conta nova: entra de novo
    }
    Proteger-Pasta $PASTA

    # Tarefa: a cada 1 minuto, como SYSTEM (dados a cada 5 min, acoes a cada 15 s)
    $cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PASTA\lamic-agente.ps1`""
    & schtasks.exe /Create /TN $TAREFA /SC MINUTE /MO 1 /RU SYSTEM /RL HIGHEST /F /TR $cmd | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao criar a tarefa agendada.' }

    Remove-Item "$PASTA\ultimo-envio.txt" -Force -ErrorAction SilentlyContinue   # forca envio ja
    & schtasks.exe /Run /TN $TAREFA | Out-Null
    Write-Host ' Aguardando o primeiro envio...'
    for ($i = 0; $i -lt 30 -and -not (Test-Path "$PASTA\ultimo-envio.txt"); $i++) { Start-Sleep -Seconds 1 }

    Write-Host ''
    if (Test-Path "$PASTA\ultimo-envio.txt") { Write-Host (' ' + (Get-Content "$PASTA\ultimo-envio.txt" -Raw)) -ForegroundColor Green }
    else { Write-Host ' (ainda enviando - confira no sistema em 1 ou 2 minutos)' }
    Write-Host " Este PC: $env:COMPUTERNAME   |   Acoes remotas: $(if (Test-Path "$PASTA\chave-publica.txt") { 'ATIVAS' } else { 'desligadas' })"
} catch {
    Write-Host ''
    Write-Host (' ERRO: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
