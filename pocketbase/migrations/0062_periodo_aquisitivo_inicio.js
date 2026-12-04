/**
 * Migração 0062 — Controle simplificado de férias: campo `periodo_aquisitivo_inicio`.
 *
 * Nova regra (substitui o recálculo histórico por aniversários desde a admissão):
 * - O controle de férias passa a ser ancorado num campo EDITÁVEL "Período Aquisitivo Atual"
 *   (`onboardings.periodo_aquisitivo_inicio`, date), que marca o INÍCIO do ciclo atual.
 * - Fim do período aquisitivo = início + 12 meses.
 * - "Férias vencem em" = FIM do período aquisitivo + 12 meses = início + 24 meses.
 * - Cada NOVA concessão registrada avança o campo em +1 ano (feita no serviço, na UI).
 *
 * Estratégia (idempotente, no-op em base vazia):
 * 1. Adiciona o campo date (se não existir).
 * 2. Backfill: para onboardings ativos com admissão e sem campo preenchido, grava o
 *    ÚLTIMO aniversário da admissão já atingido (ex.: admissão 21/01/2013, hoje 04/12/2026
 *    → 21/01/2026); se hoje ainda não chegou ao 1º aniversário, usa a própria admissão.
 *    Se existir concessão mais recente que esse marco, usa o aniversário da admissão
 *    imediatamente ANTERIOR à concessão mais recente (ciclo que ela quitou) — derivando
 *    o ciclo atual das concessões quando possível, sem exigir o histórico completo.
 */
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('onboardings')

    if (!col.fields.getByName('periodo_aquisitivo_inicio')) {
      col.fields.add(new DateField({ name: 'periodo_aquisitivo_inicio' }))
      app.save(col)
    }

    // ---- Backfill idempotente ----
    const avancarAnos = (dataBase, anos) => {
      const limpo = (dataBase || '').slice(0, 10)
      const partes = limpo.split('-').map(Number)
      if (partes.length < 3 || isNaN(partes[0]) || isNaN(partes[1]) || isNaN(partes[2])) return ''
      const [ano, mes, dia] = partes
      const novoAno = ano + anos
      const ultimoDiaNovoMes = new Date(Date.UTC(novoAno, mes, 0)).getUTCDate()
      const diaFinal = Math.min(dia, ultimoDiaNovoMes)
      return `${novoAno}-${String(mes).padStart(2, '0')}-${String(diaFinal).padStart(2, '0')}`
    }

    const hoje = new Date()
    const hojeYmd = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`

    const onboardings = app.findRecordsByFilter('onboardings', 'desligado != true', '', 0, 0)
    let preenchidos = 0
    let semAdmissao = 0

    for (const o of onboardings) {
      const atual = (o.getString('periodo_aquisitivo_inicio') || '').slice(0, 10)
      if (atual && atual.length >= 10) continue // já definido — idempotente

      const admissao = (o.getString('data_admissao') || o.getString('data_inicio') || '').slice(
        0,
        10,
      )
      if (!admissao || admissao.length < 10) {
        semAdmissao++
        continue
      }

      // Último aniversário da admissão já atingido (default do campo)
      let inicio = admissao
      let proximo = avancarAnos(admissao, 1)
      let guard = 0
      while (proximo && proximo <= hojeYmd && guard < 200) {
        inicio = proximo
        proximo = avancarAnos(inicio, 1)
        guard++
      }

      // Se existir concessão mais recente que esse marco, o ciclo atual é o anterior a ela
      const concessoes = app.findRecordsByFilter(
        'ferias_concessoes',
        `onboarding = '${o.id}'`,
        '-data_inicio',
        1,
        0,
      )
      if (concessoes.length > 0) {
        const concessao = (concessoes[0].getString('data_inicio') || '').slice(0, 10)
        if (concessao && concessao >= inicio) {
          // recua para o aniversário da admissão imediatamente anterior à concessão
          let candidato = admissao
          let seguinte = avancarAnos(admissao, 1)
          let g2 = 0
          while (seguinte && seguinte <= concessao && g2 < 200) {
            candidato = seguinte
            seguinte = avancarAnos(candidato, 1)
            g2++
          }
          inicio = candidato
        }
      }

      if (!inicio) continue

      o.set('periodo_aquisitivo_inicio', inicio)
      app.save(o)
      preenchidos++
    }

    console.log(
      `0062: periodo_aquisitivo_inicio preenchido em ${preenchidos} onboarding(s) (${semAdmissao} sem admissão, ignorados)`,
    )
  },
  (app) => {
    const col = app.findCollectionByNameOrId('onboardings')
    if (col.fields.getByName('periodo_aquisitivo_inicio')) {
      col.fields.removeByName('periodo_aquisitivo_inicio')
      app.save(col)
    }
  },
)
