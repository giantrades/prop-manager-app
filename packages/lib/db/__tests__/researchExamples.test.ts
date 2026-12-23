import { describe, expect, it } from 'vitest';
import { DataService } from '../DataService';
import { MemoryDbAdapter } from '../adapter';
import { captureResearchWindow, createResearchAiPacket, createResearchCatalogPacket } from '../researchExamples';

const bars = Array.from({ length: 10 }, (_, i) => ({
  time: 1_700_000_000 + i * 60,
  open: 100 + i,
  high: 102 + i,
  low: 99 + i,
  close: 101 + i,
  volume: i * 10,
  ticks: i * 2,
}));

describe('research examples', () => {
  it('separates fully preceding bars from the selected and post-decision windows', () => {
    const captured = captureResearchWindow(bars, bars[5].time, bars[3].time, 2);

    expect(captured?.decisionTime).toBe(new Date(bars[3].time * 1000).toISOString());
    expect(captured?.selectedFrom).toBe(new Date(bars[3].time * 1000).toISOString());
    expect(captured?.selectedTo).toBe(new Date(bars[5].time * 1000).toISOString());
    expect(captured?.preDecisionContext.map((bar) => bar.time)).toEqual([bars[1].time, bars[2].time]);
    expect(captured?.selectedBars.map((bar) => bar.time)).toEqual([bars[3].time, bars[4].time, bars[5].time]);
    expect(captured?.postDecisionContext.map((bar) => bar.time)).toEqual([bars[6].time, bars[7].time]);
    expect(captured?.selectedBars[1].volume).toBe(bars[4].volume);
    expect(captured?.loadedBarCount).toBe(bars.length);
  });

  it('rejects a selection that does not map to the loaded candles', () => {
    expect(captureResearchWindow(bars, bars[0].time, 0)).toBeNull();
    expect(captureResearchWindow([], bars[0].time, bars[1].time)).toBeNull();
  });

  it('persists research examples through the DataService repository', async () => {
    const ds = new DataService({
      adapter: new MemoryDbAdapter(),
      deviceId: 'research-test',
      channel: null,
    });

    const saved = await ds.researchExamples.put({
      id: 'example-1',
      symbol: 'MNQ',
      timeframe: '1m',
      outcome: 'loser',
      direction: 'long',
      decisionTime: '2026-01-01T10:00:00.000Z',
      selectedFrom: '2026-01-01T10:00:00.000Z',
      selectedTo: '2026-01-01T10:03:00.000Z',
      contextFrom: '2026-01-01T09:00:00.000Z',
      contextTo: '2026-01-01T11:00:00.000Z',
      preDecisionContext: [],
      selectedBars: [],
      postDecisionContext: [],
      loadedBarCount: 0,
      chartImageDataUrl: 'data:image/jpeg;base64,dGVzdA==',
      drawings: [
        {
          id: 'fib-1',
          type: 'fib',
          label: 'Swing',
          from: { time: 1_700_000_000, price: 98 },
          to: { time: 1_700_000_300, price: 104 },
          levels: [0, 0.382, 0.618, 1],
        },
      ],
      orderPlan: {
        status: 'proposed',
        side: 'long',
        entryOrderType: 'limit',
        timeInForce: 'day',
        quantityUnit: 'contracts',
        entryPrice: 100,
        quantity: 2,
        stopLossPrice: 98,
        stopLossQuantity: 2,
        targets: [{ price: 104, quantity: 1 }],
      },
      dataSource: 'quantower',
      strategyId: 'strategy-1',
      aiReview: 'Hipótese: revisar entrada somente com candle anterior fechado.',
      aiReviewUpdatedAt: '2026-01-01T10:04:00.000Z',
      createdAt: '2026-01-01T10:00:00.000Z',
    });

    expect((await ds.researchExamples.bySymbol('MNQ')).map((row) => row.id)).toEqual(['example-1']);
    const packet = createResearchAiPacket(saved, 'example-1.jpg', '2026-01-01T10:05:00.000Z');
    expect(packet.aiGuidance.structuredEntryContextNoLookahead).toBe(true);
    expect(packet.aiGuidance.chartImageMayContainPostDecisionData).toBe(true);
    expect(packet.aiGuidance.chartImageUseForEntryAssessment).toBe(false);
    expect(packet.decision.fullyClosedBarsBeforeDecision).toEqual([]);
    expect(packet.proposedOrderPlan?.status).toBe('proposed');
    expect(packet.chartImageFile).toBe('example-1.jpg');
    expect(packet.strategyId).toBe('strategy-1');
    expect(packet.chartAnnotations).toHaveLength(1);
    expect(packet.aiGuidance.chartAnnotationsAreHumanVisualAnnotations).toBe(true);
    expect(packet.aiReview).toContain('candle anterior fechado');
    const catalog = createResearchCatalogPacket([saved], '2026-01-01T10:06:00.000Z', [{
      id: 'strategy-1', name: 'Rompimento', status: 'research', createdAt: '2026-01-01T09:00:00Z',
      updatedAt: '2026-01-01T09:00:00Z', deviceId: 'research-test', version: 1,
    } as never]);
    expect(catalog.schemaVersion).toBe('giantrades.research-catalog.v1');
    expect(catalog.exampleCount).toBe(1);
    expect(catalog.strategies[0].name).toBe('Rompimento');
    expect(catalog.examples[0].chartImageFile).toBe('MNQ-1m-2026-01-01T10-00-00-000Z.jpg');
    expect(catalog.aiGuidance.doNotClaimValidatedEdgeFromThisCatalogAlone).toBe(true);
    ds.disposeBroadcast();
  });
});
