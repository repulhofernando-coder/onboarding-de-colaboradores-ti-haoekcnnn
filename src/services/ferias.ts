import pb from '@/lib/pocketbase/client'
import type { Onboarding, FeriasConcessaoModel, TipoConcessaoFerias } from '@/types/onboarding'
import { formatShortDate } from '@/lib/dateUtils'

export type FeriasStatus = 'em_dia' | 'vencendo' | 'vencido' | 'sem_admissao' | 'desligado'

export interface FeriasCalculoInfo {
  dataAdmissao: string | null
  dataVencimento: string | null
  vencimentoFormatado: string
  status: FeriasStatus
  diasRestantes: number | null
  labelBadge: string
  corDot: string
  corBg: string
  corBorder: string
  corTexto: string
  iconeCor: string
  descricao: string
  // Ciclo atual (âncora = campo editável "Período Aquisitivo Atual")
  dataInicioAquisitivo: string | null
  dataFimAquisitivo: string | null
  dataFimConcessivo: string | null
  origemCiclo: 'campo' | 'derivado' | 'calculado'
}

const FERIAS_INFO_VAZIA_OPC = {
  dataInicioAquisitivo: null as string | null,
  dataFimAquisitivo: null as string | null,
  dataFimConcessivo: null as string | null,
  origemCiclo: 'calculado' as const,
}

/**
 * Avança uma data (YYYY-MM-DD) em N ANOS preservando o dia/mês da âncora.
 * Se o ano alvo não tiver o dia (ex: 29 de fev em ano comum), ajusta para o último dia do mês.
 */
export function avancarAnos(dataBaseIsoOuYmd: string, anos = 1): string {
  if (!dataBaseIsoOuYmd) return ''
  const limpo = dataBaseIsoOuYmd.slice(0, 10)
  const partes = limpo.split('-').map(Number)
  if (partes.length < 3 || isNaN(partes[0]) || isNaN(partes[1]) || isNaN(partes[2])) {
    return ''
  }
  const [ano, mes, dia] = partes
  const novoAno = ano + anos
  // Tratamento seguro para bissexto: se dia 29 de fevereiro for para ano comum, cai no dia 28
  const ultimoDiaNovoMes = new Date(Date.UTC(novoAno, mes, 0)).getUTCDate()
  const diaFinal = Math.min(dia, ultimoDiaNovoMes)

  const mesStr = String(mes).padStart(2, '0')
  const diaStr = String(diaFinal).padStart(2, '0')
  return `${novoAno}-${mesStr}-${diaStr}`
}

/**
 * Avança uma data (YYYY-MM-DD) em N MESES preservando o dia.
 * (dia 31 em mês de 30 dias cai no dia 30; fev recebe o último dia existente)
 */
export function avancarMeses(dataBaseIsoOuYmd: string, meses = 12): string {
  if (!dataBaseIsoOuYmd) return ''
  const limpo = dataBaseIsoOuYmd.slice(0, 10)
  const partes = limpo.split('-').map(Number)
  if (partes.length < 3 || isNaN(partes[0]) || isNaN(partes[1]) || isNaN(partes[2])) {
    return ''
  }
  const [ano, mes, dia] = partes
  const totalMeses = ano * 12 + (mes - 1) + meses
  const novoAno = Math.floor(totalMeses / 12)
  const novoMes = (totalMeses % 12) + 1
  const ultimoDiaNovoMes = new Date(Date.UTC(novoAno, novoMes, 0)).getUTCDate()
  const diaFinal = Math.min(dia, ultimoDiaNovoMes)
  return `${novoAno}-${String(novoMes).padStart(2, '0')}-${String(diaFinal).padStart(2, '0')}`
}

/**
 * REGRA SIMPLIFICADA (substitui o varredura histórica de aniversários desde a admissão):
 *
 * - "Período Aquisitivo Atual" (`periodo_aquisitivo_inicio`): campo EDITÁVEL, persistido no
 *   onboarding, que marca o INÍCIO do ciclo atual. Valor default: último aniversário da
 *   data de admissão já atingido (calculado; a migração 0062 o preencheu nos registros
 *   existentes).
 * - Fim do período aquisitivo = início + 12 meses.
 * - "Férias vencem em" = FIM do período aquisitivo + 12 meses (= início + 24 meses).
 * - Cada NOVA concessão registrada avança o campo em +1 ano (feito no
 *   feriasService.registrarConcessao) — o histórico é apenas um registro prático e NÃO
 *   precisa conter todas as concessões desde a admissão.
 * - 🔴 Vencido somente se HOJE ultrapassar "Férias vencem em".
 */
export function calcularCicloFerias(
  dataAdmissaoYmd: string,
  periodoAquisitivoInicio?: string | null,
): { inicioAquisitivo: string; fimAquisitivo: string; fimConcessivo: string } {
  const inicio = (periodoAquisitivoInicio || dataAdmissaoYmd || '').slice(0, 10)
  if (!inicio || inicio.length < 10) {
    return { inicioAquisitivo: '', fimAquisitivo: '', fimConcessivo: '' }
  }
  return {
    inicioAquisitivo: inicio,
    fimAquisitivo: avancarMeses(inicio, 12),
    fimConcessivo: avancarMeses(inicio, 24),
  }
}

/**
 * Último aniversário da data informada já atingido (ou a própria data, se ainda sem aniversário).
 * É o DEFAULT do campo editável "Período Aquisitivo Atual".
 */
export function calcularAniversarioAquisitivo(
  dataAdmissaoYmd: string,
  _naoUsado?: string | null,
): string {
  const admissao = (dataAdmissaoYmd || '').slice(0, 10)
  if (!admissao || admissao.length < 10) return ''

  const hoje = new Date()
  const hojeYmd = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`

  let inicio = admissao
  let proximo = avancarAnos(admissao, 1)
  let guard = 0
  while (proximo && proximo <= hojeYmd && guard < 200) {
    inicio = proximo
    proximo = avancarAnos(inicio, 1)
    guard++
  }
  return inicio
}

/**
 * Compatibilidade com chamadas existentes: "Férias vencem em" a partir do INÍCIO do ciclo
 * (= fim do período aquisitivo + 12 meses = início + 24 meses).
 */
export function calcularVencimentoFerias(dataBaseIsoOuYmd: string): string {
  return avancarMeses(dataBaseIsoOuYmd, 24)
}

/**
 * Determina o status de férias pela REGRA SIMPLIFICADA:
 * - Âncora = campo editável `periodo_aquisitivo_inicio` (fallback: último aniversário da
 *   admissão; nunca exige o histórico completo de concessões).
 * - "Férias vencem em" = fim do período aquisitivo + 12 meses.
 * - 🔴 Vencido APENAS se HOJE > "Férias vencem em".
 * - 🟡 Vencendo: faltam 30 dias ou menos para o vencimento; 🟢 Em dia, caso contrário.
 */
export function avaliarStatusFerias(
  onboarding: Pick<
    Onboarding,
    | 'data_admissao'
    | 'ferias_vencimento'
    | 'data_inicio'
    | 'desligado'
    | 'periodo_aquisitivo_inicio'
  >,
  _ultimaConcessao?: Pick<FeriasConcessaoModel, 'data_inicio'> | null,
): FeriasCalculoInfo {
  const admissao = onboarding.data_admissao || onboarding.data_inicio || null

  // Se o colaborador estiver desligado, não entra em cálculos nem alertas de férias
  if (onboarding.desligado) {
    return {
      dataAdmissao: admissao ? admissao.slice(0, 10) : null,
      dataVencimento: null,
      vencimentoFormatado: 'Colaborador desligado',
      status: 'desligado',
      diasRestantes: null,
      labelBadge: 'Desligado',
      corDot: 'bg-slate-400',
      corBg: 'bg-slate-100 text-slate-600 border-slate-200',
      corBorder: 'border-slate-300',
      corTexto: 'text-slate-600',
      iconeCor: 'text-slate-400',
      descricao: 'Colaborador desligado — excluído do controle de férias ativas.',
      ...FERIAS_INFO_VAZIA_OPC,
    }
  }

  // Origem do ciclo: 1º o campo editável; fallback: último aniversário da admissão
  const campo = (onboarding.periodo_aquisitivo_inicio || '').slice(0, 10)
  const origemCiclo: FeriasCalculoInfo['origemCiclo'] = campo ? 'campo' : 'calculado'
  const inicioCiclo = campo || (admissao ? calcularAniversarioAquisitivo(admissao) : '')

  if (!admissao && !inicioCiclo) {
    return {
      dataAdmissao: null,
      dataVencimento: null,
      vencimentoFormatado: 'Não informado',
      status: 'sem_admissao',
      diasRestantes: null,
      labelBadge: 'Sem admissão',
      corDot: 'bg-gray-400',
      corBg: 'bg-gray-50 text-gray-600 border-gray-200',
      corBorder: 'border-gray-300',
      corTexto: 'text-gray-600',
      iconeCor: 'text-gray-400',
      descricao: 'Data de contratação/admissão ainda não cadastrada.',
      ...FERIAS_INFO_VAZIA_OPC,
    }
  }

  const ciclo = calcularCicloFerias(admissao || '', inicioCiclo)
  const vencimento = ciclo.fimConcessivo

  // Compara vencimento com a data de "hoje" à meia-noite (UTC / data local)
  const hoje = new Date()
  const hojeAno = hoje.getFullYear()
  const hojeMes = hoje.getMonth()
  const hojeDia = hoje.getDate()
  const dataHojeUtc = new Date(Date.UTC(hojeAno, hojeMes, hojeDia))

  const [vAno, vMes, vDia] = vencimento.split('-').map(Number)
  const dataVencUtc = new Date(Date.UTC(vAno, vMes - 1, vDia))

  const diffMs = dataVencUtc.getTime() - dataHojeUtc.getTime()
  const diasRestantes = Math.round(diffMs / (1000 * 60 * 60 * 24))

  const vencimentoFormatado = formatShortDate(vencimento)
  const baseInfo = {
    dataAdmissao: admissao ? admissao.slice(0, 10) : null,
    dataInicioAquisitivo: ciclo.inicioAquisitivo,
    dataFimAquisitivo: ciclo.fimAquisitivo,
    dataFimConcessivo: ciclo.fimConcessivo,
    origemCiclo,
  }

  if (diasRestantes < 0) {
    const diasAtraso = Math.abs(diasRestantes)
    return {
      ...baseInfo,
      dataVencimento: vencimento,
      vencimentoFormatado,
      status: 'vencido',
      diasRestantes,
      labelBadge: `Vencido há ${diasAtraso} ${diasAtraso === 1 ? 'dia' : 'dias'}`,
      corDot: 'bg-red-500',
      corBg: 'bg-red-50 text-red-700 border-red-200',
      corBorder: 'border-red-400',
      corTexto: 'text-red-700',
      iconeCor: 'text-red-600',
      descricao: `O período concessivo terminou em ${vencimentoFormatado} (12 meses após o fim do período aquisitivo iniciado em ${formatShortDate(ciclo.inicioAquisitivo)}). Concessão imediata necessária.`,
    }
  }

  if (diasRestantes <= 30) {
    return {
      ...baseInfo,
      dataVencimento: vencimento,
      vencimentoFormatado,
      status: 'vencendo',
      diasRestantes,
      labelBadge:
        diasRestantes === 0
          ? 'Vence hoje'
          : `Vence em ${diasRestantes} ${diasRestantes === 1 ? 'dia' : 'dias'}`,
      corDot: 'bg-amber-500',
      corBg: 'bg-amber-50 text-amber-800 border-amber-200',
      corBorder: 'border-amber-400',
      corTexto: 'text-amber-800',
      iconeCor: 'text-amber-600',
      descricao: `O limite concessivo vence em ${vencimentoFormatado} (dentro dos próximos 30 dias).`,
    }
  }

  return {
    ...baseInfo,
    dataVencimento: vencimento,
    vencimentoFormatado,
    status: 'em_dia',
    diasRestantes,
    labelBadge: `Em dia • Vence em ${vencimentoFormatado}`,
    corDot: 'bg-emerald-500',
    corBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    corBorder: 'border-emerald-300',
    corTexto: 'text-emerald-700',
    iconeCor: 'text-emerald-600',
    descricao: `Férias em dia. Limite concessivo em ${vencimentoFormatado} (${diasRestantes} dias restantes).`,
  }
}

export const feriasService = {
  /**
   * Lista todas as concessões de férias de um colaborador (onboarding_id ou lista de ids).
   */
  async listByOnboarding(onboardingId: string): Promise<FeriasConcessaoModel[]> {
    if (!onboardingId) return []
    try {
      return await pb.collection('ferias_concessoes').getFullList<FeriasConcessaoModel>({
        filter: `onboarding = '${onboardingId}'`,
        sort: '-data_inicio',
        expand: 'registrado_por,onboarding',
      })
    } catch (err) {
      console.error('[feriasService] listByOnboarding erro:', err)
      return []
    }
  },

  /**
   * Lista todas as concessões de férias do sistema (usado para agregar histórico por pessoa).
   */
  async listAll(): Promise<FeriasConcessaoModel[]> {
    try {
      return await pb.collection('ferias_concessoes').getFullList<FeriasConcessaoModel>({
        sort: '-data_inicio',
        expand: 'registrado_por,onboarding',
      })
    } catch (err) {
      console.error('[feriasService] listAll erro:', err)
      return []
    }
  },

  /**
   * Atualiza o INÍCIO do Período Aquisitivo Atual (campo editável, RH/Admin).
   * - Persiste `onboardings.periodo_aquisitivo_inicio`;
   * - "Férias vencem em" é sempre recalculado: fim do aquisitivo (+12m) + 12m do concessivo;
   * - Registra a alteração em logs_auditoria.
   */
  async atualizarPeriodoAquisitivo(params: {
    onboardingId: string
    colaboradorNome: string
    novoInicio: string // YYYY-MM-DD
    autorId: string
    autorNome: string
    autorRole: string
  }): Promise<Onboarding> {
    const inicioYmd = params.novoInicio.slice(0, 10)
    if (!inicioYmd || inicioYmd.length < 10) {
      throw new Error('Informe uma data válida para o Período Aquisitivo Atual.')
    }

    const onbAtual = await pb.collection('onboardings').getOne<Onboarding>(params.onboardingId)
    const antigoInicio = (onbAtual.periodo_aquisitivo_inicio || '').slice(0, 10)

    const novoVencimento = calcularVencimentoFerias(inicioYmd) // início + 24m

    const atualizado = await pb.collection('onboardings').update<Onboarding>(params.onboardingId, {
      periodo_aquisitivo_inicio: inicioYmd,
      ferias_vencimento: novoVencimento,
    })

    // Registrar auditoria
    try {
      await pb.collection('logs_auditoria').create({
        onboarding_id: params.onboardingId,
        colaborador_nome: params.colaboradorNome,
        usuario_id: params.autorId || null,
        usuario_nome: params.autorNome,
        usuario_role: params.autorRole,
        acao: 'Alteração do Período Aquisitivo Atual',
        detalhes: `Início do Período Aquisitivo Atual alterado de "${antigoInicio ? formatShortDate(antigoInicio) : '(não definido)'}" para "${formatShortDate(inicioYmd)}" por ${params.autorNome} (${params.autorRole.toUpperCase()}). Novo limite concessivo de férias: ${formatShortDate(novoVencimento)}.`,
        fora_prazo: false,
        destaque_prazo: '',
        metadata: {
          tipo: 'periodo_aquisitivo_alterado',
          inicio_anterior: antigoInicio,
          inicio_novo: inicioYmd,
          ferias_vencimento_novo: novoVencimento,
        },
      })
    } catch (errAudit) {
      console.warn('[feriasService] Erro ao registrar auditoria do período aquisitivo:', errAudit)
    }

    return atualizado
  },

  /**
   * Atualiza a Data de Contratação (Admissão) do colaborador.
   * Restrito a RH e Admin (validado no componente e no backend).
   * - Se o campo editável ainda está no default (sem edição manual), reancora o ciclo no
   *   último aniversário da nova admissão;
   * - "Férias vencem em" é sempre recalculado: fim do aquisitivo + 12 meses;
   * - Registra a alteração em logs_auditoria.
   */
  async atualizarDataAdmissao(params: {
    onboardingId: string
    colaboradorNome: string
    novaDataAdmissao: string // YYYY-MM-DD
    autorId: string
    autorNome: string
    autorRole: string
  }): Promise<Onboarding> {
    const dataYmd = params.novaDataAdmissao.slice(0, 10)
    const onbAtual = await pb.collection('onboardings').getOne<Onboarding>(params.onboardingId)
    const antigaAdmissao = onbAtual.data_admissao
      ? onbAtual.data_admissao.slice(0, 10)
      : onbAtual.data_inicio?.slice(0, 10) || '(não definida)'

    // Reancora o ciclo: último aniversário da NOVA admissão
    const novoInicioCiclo = calcularAniversarioAquisitivo(dataYmd)
    const novoVencimento = calcularVencimentoFerias(novoInicioCiclo)

    const atualizado = await pb.collection('onboardings').update<Onboarding>(params.onboardingId, {
      data_admissao: dataYmd,
      periodo_aquisitivo_inicio: novoInicioCiclo,
      ferias_vencimento: novoVencimento,
    })

    // Registrar auditoria
    try {
      await pb.collection('logs_auditoria').create({
        onboarding_id: params.onboardingId,
        colaborador_nome: params.colaboradorNome,
        usuario_id: params.autorId || null,
        usuario_nome: params.autorNome,
        usuario_role: params.autorRole,
        acao: 'Alteração da Data de Admissão',
        detalhes: `Data de admissão alterada de "${formatShortDate(antigaAdmissao)}" para "${formatShortDate(dataYmd)}" por ${params.autorNome} (${params.autorRole.toUpperCase()}). Ciclo reancorado no aniversário da nova admissão (${formatShortDate(novoInicioCiclo)}); novo limite concessivo: ${formatShortDate(novoVencimento)}.`,
        fora_prazo: false,
        destaque_prazo: '',
        metadata: {
          tipo: 'admissao_alterada',
          data_admissao_anterior: antigaAdmissao,
          data_admissao_nova: dataYmd,
          periodo_aquisitivo_inicio: novoInicioCiclo,
          ferias_vencimento_novo: novoVencimento,
        },
      })
    } catch (errAudit) {
      console.warn('[feriasService] Erro ao registrar auditoria de admissão:', errAudit)
    }

    return atualizado
  },

  /**
   * Registra a CONCESSÃO de férias tiradas pelo colaborador.
   * - data_inicio: início do gozo
   * - tipo: 'integral' | 'fracionada'
   * - AVANÇA o ciclo: "Período Aquisitivo Atual" +1 ano e, com isso, "Férias vencem em"
   *   também avança +1 ano (sempre fim do aquisitivo + 12 meses).
   * - Atualiza onboarding.periodo_aquisitivo_inicio e onboarding.ferias_vencimento
   * - Grava registro na coleção ferias_concessoes (histórico prático — não precisa conter
   *   todas as concessões desde a admissão)
   * - Alimenta logs_auditoria e a Trajetória
   */
  async registrarConcessao(params: {
    onboardingId: string
    colaboradorNome: string
    colaboradorSetor?: string
    dataInicio: string // YYYY-MM-DD
    tipo: TipoConcessaoFerias
    observacao?: string
    autorId: string
    autorNome: string
    autorRole: string
  }): Promise<{
    concessao: FeriasConcessaoModel
    onboarding: Onboarding
    novoVencimento: string
    novoInicioCiclo: string
  }> {
    const dataInicioYmd = params.dataInicio.slice(0, 10)

    // Ciclo atual: campo editável → fallback último aniversário da admissão
    const onbParaCalculo = await pb
      .collection('onboardings')
      .getOne<Onboarding>(params.onboardingId)
    const admissaoBase = onbParaCalculo.data_admissao || onbParaCalculo.data_inicio || ''
    const cicloAtual =
      (onbParaCalculo.periodo_aquisitivo_inicio || '').slice(0, 10) ||
      (admissaoBase ? calcularAniversarioAquisitivo(admissaoBase) : '')

    // NOVA concessão → Período Aquisitivo Atual avança +1 ANO (a partir do ciclo atual)
    const novoInicioCiclo = cicloAtual ? avancarAnos(cicloAtual, 1) : dataInicioYmd
    const novoVencimento = calcularVencimentoFerias(novoInicioCiclo)

    // 1. Cria o registro na coleção ferias_concessoes
    const concessao = await pb.collection('ferias_concessoes').create<FeriasConcessaoModel>({
      onboarding: params.onboardingId,
      colaborador_setor: params.colaboradorSetor || '',
      data_inicio: dataInicioYmd,
      tipo: params.tipo,
      registrado_por: params.autorId || null,
      registrado_por_nome: params.autorNome,
      observacao: params.observacao?.trim() || '',
    })

    // 2. Avança o ciclo no onboarding (+1 ano; vencimento = fim aquisitivo + 12m)
    const onboardingAtualizado = await pb
      .collection('onboardings')
      .update<Onboarding>(params.onboardingId, {
        periodo_aquisitivo_inicio: novoInicioCiclo,
        ferias_vencimento: novoVencimento,
      })

    // 3. Registrar na auditoria oficial (logs_auditoria)
    const tipoLabel = params.tipo === 'integral' ? 'Integral (30 dias)' : 'Fracionada'
    try {
      await pb.collection('logs_auditoria').create({
        onboarding_id: params.onboardingId,
        colaborador_nome: params.colaboradorNome,
        usuario_id: params.autorId || null,
        usuario_nome: params.autorNome,
        usuario_role: params.autorRole,
        acao: 'Concessão de Férias',
        detalhes: `Concessão de férias (${tipoLabel}) iniciada em ${formatShortDate(dataInicioYmd)} registrada por ${params.autorNome} (${params.autorRole.toUpperCase()}). Período Aquisitivo Atual avançado para ${formatShortDate(novoInicioCiclo)} (+1 ano) — novo limite concessivo: ${formatShortDate(novoVencimento)}.${params.observacao ? ` Obs: ${params.observacao}` : ''}`,
        fora_prazo: false,
        destaque_prazo: '',
        metadata: {
          concessao_id: concessao.id,
          tipo: params.tipo,
          data_inicio: dataInicioYmd,
          periodo_aquisitivo_inicio_novo: novoInicioCiclo,
          novo_vencimento: novoVencimento,
          observacao: params.observacao || '',
        },
      })
    } catch (errAudit) {
      console.warn('[feriasService] Erro ao registrar auditoria de concessao de férias:', errAudit)
    }

    return {
      concessao,
      onboarding: onboardingAtualizado,
      novoVencimento,
      novoInicioCiclo,
    }
  },

  /**
   * Exclui um registro de concessão de férias (caso lançado por engano por RH/Admin).
   * O ciclo (campo editável) NÃO é reescrito automaticamente — é histórico prático;
   * RH/Admin ajusta o "Período Aquisitivo Atual" manualmente se necessário.
   */
  async excluirConcessao(params: {
    concessaoId: string
    onboardingId: string
    colaboradorNome: string
    autorId: string
    autorNome: string
    autorRole: string
  }): Promise<Onboarding> {
    await pb.collection('ferias_concessoes').delete(params.concessaoId)

    const atualizado = await pb.collection('onboardings').getOne<Onboarding>(params.onboardingId)

    try {
      await pb.collection('logs_auditoria').create({
        onboarding_id: params.onboardingId,
        colaborador_nome: params.colaboradorNome,
        usuario_id: params.autorId || null,
        usuario_nome: params.autorNome,
        usuario_role: params.autorRole,
        acao: 'Exclusão de Concessão de Férias',
        detalhes: `Registro de concessão de férias removido por ${params.autorNome} (${params.autorRole.toUpperCase()}). O Período Aquisitivo Atual não foi alterado — ajuste manual disponível ao RH/Admin, se necessário.`,
        fora_prazo: false,
        destaque_prazo: '',
        metadata: {
          concessao_excluida_id: params.concessaoId,
        },
      })
    } catch (errAudit) {
      console.warn('[feriasService] Erro ao auditar exclusão de concessão:', errAudit)
    }

    return atualizado
  },
}
