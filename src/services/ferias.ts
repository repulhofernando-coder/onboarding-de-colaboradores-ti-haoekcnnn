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
  // Campos enriquecidos da regra CLT completa (2 períodos)
  dataInicioAquisitivo: string | null
  dataFimAquisitivo: string | null
  dataFimConcessivo: string | null
}

const FERIAS_INFO_VAZIA_OPC = {
  dataInicioAquisitivo: null as string | null,
  dataFimAquisitivo: null as string | null,
  dataFimConcessivo: null as string | null,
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
 * Fim do período concessivo = início do ciclo + 24 meses (2 anos).
 * Cai sempre no dia/mês da admissão (âncora do ciclo).
 */
export function calcularVencimentoFerias(dataBaseIsoOuYmd: string): string {
  return avancarAnos(dataBaseIsoOuYmd, 2)
}

/**
 * REGRA CLT COMPLETA — dois períodos, âncora sempre no aniversário da DATA DE ADMISSÃO:
 *
 * - Período AQUISITIVO: 12 meses, contado do aniversário da admissão. Cada ciclo quitado
 *   no Histórico de Concessões avança o INÍCIO do período aquisitivo em +1 ano.
 * - Fim do período aquisitivo: início do ciclo atual + 12 meses.
 * - "Férias vencem em" (fim do período CONCESSIVO): fim do período aquisitivo + 12 meses,
 *   totalizando 24 meses desde o início do ciclo atual — caindo sempre no dia/mês da admissão.
 * - 🔴 Vencido somente se HOJE ultrapassar essa data limite de 24 meses.
 *
 * Ex.: admissão 01/09/2011, concessão lançada em 05/03/2015:
 *   - Início do ciclo atual = 01/09/2014 (1º aniversário da admissão anterior à concessão).
 *   - Fim do período aquisitivo = 01/09/2015 (início + 12m).
 *   - Férias vencem em = 01/09/2016 (início + 24m).
 */
export function calcularCicloFerias(
  dataAdmissaoYmd: string,
  dataConcessaoYmd?: string | null,
): { inicioAquisitivo: string; fimAquisitivo: string; fimConcessivo: string } {
  const admissao = (dataAdmissaoYmd || '').slice(0, 10)
  if (!admissao || admissao.length < 10) {
    return { inicioAquisitivo: '', fimAquisitivo: '', fimConcessivo: '' }
  }

  // Início do ciclo atual: último aniversário da admissão já atingido no contrato.
  // Sem concessão registrada (ou concessão futura), o ciclo em curso começou na própria
  // admissão; com concessões, avança +1 ano por ciclo quitado (1º aniversário da admissão
  // anterior à concessão mais recente).
  let inicio = admissao
  const concessao = (dataConcessaoYmd || '').slice(0, 10)
  if (concessao && concessao.length >= 10) {
    let proximo = avancarAnos(admissao, 1)
    let guard = 0
    while (proximo && proximo <= concessao && guard < 200) {
      inicio = proximo
      proximo = avancarAnos(inicio, 1)
      guard++
    }
  }

  return {
    inicioAquisitivo: inicio,
    fimAquisitivo: inicio ? avancarAnos(inicio, 1) : '',
    fimConcessivo: inicio ? avancarAnos(inicio, 2) : '',
  }
}

/**
 * Compatibilidade com as chamadas existentes: retorna a data "Férias vencem em"
 * (fim do período concessivo = início do ciclo atual + 24 meses, na âncora da admissão).
 */
export function calcularAniversarioAquisitivo(
  dataAdmissaoYmd: string,
  dataConcessaoYmd?: string | null,
): string {
  return calcularCicloFerias(dataAdmissaoYmd, dataConcessaoYmd).fimConcessivo
}

/**
 * Determina o status de férias segundo a REGRA CLT COMPLETA (dois períodos):
 * - Início do ciclo atual: aniversário da DATA DE ADMISSÃO, avançado +1 ano por ciclo
 *   quitado no Histórico de Concessões.
 * - Fim do período aquisitivo: início do ciclo + 12 meses.
 * - "Férias vencem em": início do ciclo + 24 meses (12 aquisitivo + 12 concessivo).
 * - 🔴 Vencido somente se HOJE > fim do período concessivo (limite de 24 meses).
 * - 🟡 Vencendo: faltam 30 dias ou menos para o LIMITE concessivo (janela de atenção).
 */
export function avaliarStatusFerias(
  onboarding: Pick<Onboarding, 'data_admissao' | 'ferias_vencimento' | 'data_inicio' | 'desligado'>,
  ultimaConcessao?: Pick<FeriasConcessaoModel, 'data_inicio'> | null,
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

  if (!admissao) {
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

  // REGRA CLT COMPLETA — o vencimento é SEMPRE recalculado do início do ciclo atual
  // (aniversário da admissão avançado +1 ano por ciclo quitado) + 24 meses.
  // Nunca confia em valor legado no banco (`ferias_vencimento` é só um cache de exibição).
  const ciclo = calcularCicloFerias(admissao, ultimaConcessao?.data_inicio || null)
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
    dataAdmissao: admissao.slice(0, 10),
    dataInicioAquisitivo: ciclo.inicioAquisitivo,
    dataFimAquisitivo: ciclo.fimAquisitivo,
    dataFimConcessivo: ciclo.fimConcessivo,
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
      descricao: `O período concessivo terminou em ${vencimentoFormatado} (24 meses após o início do ciclo em ${formatShortDate(ciclo.inicioAquisitivo)}). Concessão imediata necessária.`,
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
   * Atualiza a Data de Contratação (Admissão) do colaborador.
   * Restrito a RH e Admin (validado no componente e no backend).
   * Recalcula o vencimento pela regra CLT completa: aniversário da admissão avançado +1 ano
   * por ciclo quitado + 24 meses (12 aquisitivo + 12 concessivo).
   * Registra a alteração em logs_auditoria.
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

    // Verifica se já existem concessões registradas
    const concessoes = await this.listByOnboarding(params.onboardingId)
    const novoVencimento = calcularAniversarioAquisitivo(
      dataYmd,
      concessoes.length > 0 ? concessoes[0].data_inicio : null,
    )

    const atualizado = await pb.collection('onboardings').update<Onboarding>(params.onboardingId, {
      data_admissao: dataYmd,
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
        detalhes: `Data de admissão alterada de "${formatShortDate(antigaAdmissao)}" para "${formatShortDate(dataYmd)}" por ${params.autorNome} (${params.autorRole.toUpperCase()}). Novo limite concessivo de férias calculado: ${formatShortDate(novoVencimento)}.`,
        fora_prazo: false,
        destaque_prazo: '',
        metadata: {
          tipo: 'admissao_alterada',
          data_admissao_anterior: antigaAdmissao,
          data_admissao_nova: dataYmd,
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
   * - REINICIA o ciclo: cada concessão quitada avança o início do período aquisitivo em
   *   +1 ano sobre o aniversário da admissão; o novo limite ("Férias vencem em") fica
   *   24 meses após o início do novo ciclo (12 aquisitivo + 12 concessivo).
   * - Atualiza onboarding.ferias_vencimento
   * - Grava registro na coleção ferias_concessoes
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
  }): Promise<{ concessao: FeriasConcessaoModel; onboarding: Onboarding; novoVencimento: string }> {
    const dataInicioYmd = params.dataInicio.slice(0, 10)

    // Regra CLT completa: novo limite = aniversário da admissão avançado +1 ano pelo ciclo
    // quitado por esta concessão, + 24 meses (12 aquisitivo + 12 concessivo)
    const onbParaCalculo = await pb
      .collection('onboardings')
      .getOne<Onboarding>(params.onboardingId)
    const admissaoBase = onbParaCalculo.data_admissao || onbParaCalculo.data_inicio || ''
    const novoVencimento = admissaoBase
      ? calcularAniversarioAquisitivo(admissaoBase, dataInicioYmd)
      : calcularVencimentoFerias(dataInicioYmd)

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

    // 2. Reinicia o ciclo no onboarding (novo limite concessivo: ciclo atual + 24 meses)
    const onboardingAtualizado = await pb
      .collection('onboardings')
      .update<Onboarding>(params.onboardingId, {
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
        detalhes: `Concessão de férias (${tipoLabel}) iniciada em ${formatShortDate(dataInicioYmd)} registrada por ${params.autorNome} (${params.autorRole.toUpperCase()}). Ciclo aquisitivo reiniciado — novo limite concessivo (fim aquisitivo + 12 meses): ${formatShortDate(novoVencimento)}.${params.observacao ? ` Obs: ${params.observacao}` : ''}`,
        fora_prazo: false,
        destaque_prazo: '',
        metadata: {
          concessao_id: concessao.id,
          tipo: params.tipo,
          data_inicio: dataInicioYmd,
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
    }
  },

  /**
   * Exclui um registro de concessão de férias (caso lançado por engano por RH/Admin)
   * e recalcula o vencimento pela regra CLT completa (ciclo da concessão restante + 24 meses).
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

    // Recalcula o vencimento após remoção: concessão mais recente restante ou admissão original
    const restantes = await this.listByOnboarding(params.onboardingId)
    const onb = await pb.collection('onboardings').getOne<Onboarding>(params.onboardingId)
    const admissaoBase = onb.data_admissao || onb.data_inicio || ''

    const novoVencimento = calcularAniversarioAquisitivo(
      admissaoBase,
      restantes.length > 0 ? restantes[0].data_inicio : null,
    )

    const atualizado = await pb.collection('onboardings').update<Onboarding>(params.onboardingId, {
      ferias_vencimento: novoVencimento,
    })

    try {
      await pb.collection('logs_auditoria').create({
        onboarding_id: params.onboardingId,
        colaborador_nome: params.colaboradorNome,
        usuario_id: params.autorId || null,
        usuario_nome: params.autorNome,
        usuario_role: params.autorRole,
        acao: 'Exclusão de Concessão de Férias',
        detalhes: `Registro de concessão de férias removido por ${params.autorNome} (${params.autorRole.toUpperCase()}). Limite concessivo recalculado para ${formatShortDate(novoVencimento)}.`,
        fora_prazo: false,
        destaque_prazo: '',
        metadata: {
          concessao_excluida_id: params.concessaoId,
          novo_vencimento: novoVencimento,
        },
      })
    } catch (errAudit) {
      console.warn('[feriasService] Erro ao auditar exclusão de concessão:', errAudit)
    }

    return atualizado
  },
}
