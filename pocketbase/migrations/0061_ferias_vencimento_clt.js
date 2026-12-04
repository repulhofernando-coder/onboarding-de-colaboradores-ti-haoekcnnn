/**
 * Migração 0061 — Reescreve `ferias_vencimento` pela regra CLT (aniversário do contrato).
 *
 * Contexto: o cálculo antigo ancorava o vencimento na ÚLTIMA CONCESSÃO registrada
 * (concessão + 12 meses). Pela CLT, o período aquisitivo vence no aniversário da
 * DATA DE ADMISSÃO: cada concessão reinicia o ciclo, mas o novo vencimento é o
 * próximo aniversário do contrato POSTERIOR à concessão — nunca concessão + 12m.
 *
 * Ex.: admissão 01/09/2011 → 1º vencimento 01/09/2012.
 *   - Concessão lançada em 05/03/2012 (antes do vencimento) → vencimento continua 01/09/2012.
 *   - Concessão lançada em 10/10/2012 (após o vencimento)  → vencimento 01/09/2013.
 *
 * Estratégia (idempotente, no-op em base vazia):
 * - Para cada onboarding não desligado com data de admissão:
 *   - Calcula o vencimento esperado (admissão + 12m, avançado após a concessão mais recente).
 *   - Grava `ferias_vencimento` somente quando divergir do valor atual.
 */
migrate(
  (app) => {
    const aniversario = (dataBase) => {
      const limpo = (dataBase || '').slice(0, 10)
      const partes = limpo.split('-').map(Number)
      if (partes.length < 3 || isNaN(partes[0]) || isNaN(partes[1]) || isNaN(partes[2])) return ''
      const [ano, mes, dia] = partes
      const novoAno = ano + 1
      const ultimoDiaNovoMes = new Date(Date.UTC(novoAno, mes, 0)).getUTCDate()
      const diaFinal = Math.min(dia, ultimoDiaNovoMes)
      return `${novoAno}-${String(mes).padStart(2, '0')}-${String(diaFinal).padStart(2, '0')}`
    }

    // Próximo aniversário do contrato estritamente posterior à concessão
    const aniversarioAquisitivo = (admissao, concessao) => {
      if (!admissao) return ''
      if (!concessao) return aniversario(admissao)
      let atual = aniversario(admissao)
      let guard = 0
      while (atual && atual <= concessao && guard < 200) {
        atual = aniversario(atual)
        guard++
      }
      return atual
    }

    const onboardings = app.findRecordsByFilter('onboardings', 'desligado != true', '', 0, 0)
    let corrigidos = 0
    let semAdmissao = 0

    for (const o of onboardings) {
      const admissao = (o.getString('data_admissao') || o.getString('data_inicio') || '').slice(
        0,
        10,
      )
      if (!admissao || admissao.length < 10) {
        semAdmissao++
        continue
      }

      // Concessão mais recente deste onboarding (por data_inicio decrescente)
      let concessaoMaisRecente = ''
      const concessoes = app.findRecordsByFilter(
        'ferias_concessoes',
        `onboarding = '${o.id}'`,
        '-data_inicio',
        1,
        0,
      )
      if (concessoes.length > 0) {
        concessaoMaisRecente = (concessoes[0].getString('data_inicio') || '').slice(0, 10)
      }

      const esperado = aniversarioAquisitivo(admissao, concessaoMaisRecente)
      if (!esperado) continue

      const atual = (o.getString('ferias_vencimento') || '').slice(0, 10)
      if (atual === esperado) continue // já correto — idempotente

      o.set('ferias_vencimento', esperado)
      app.save(o)
      corrigidos++
    }

    console.log(
      `0061: ferias_vencimento reescrito em ${corrigidos} onboarding(s) pela regra CLT (${semAdmissao} sem admissão, ignorados)`,
    )
  },
  (app) => {
    // down: não reverte dados (recálculo é correção de dado, não schema)
    console.log('0061 down: no-op')
  },
)
