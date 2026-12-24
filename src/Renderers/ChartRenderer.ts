import { INFO_MESSAGES } from '../utils/ErrorMessages';
import { Chart, ChartConfiguration, ChartDataset, registerables, Colors } from 'chart.js';
import type { BubbleDataPoint, ChartTypeRegistry, Point } from 'chart.js';
import { BaseRenderer } from './BaseRenderer';
import { getErrorMessage } from '../utils/ErrorMessages';
import { formatUnknownValue, toFiniteNumber } from '../utils/ResultFormatUtils';
import { parseEnumOption } from '../utils/ConfigParsingUtils';
import { CHART_TYPES, CHART_RENDERERS } from '../Constants/BlockConfigCatalog';
import type { ChartTypeName, ChartRendererName } from '../Constants/BlockConfigCatalog';

type ChartDataPoint = number | Point | [number, number] | BubbleDataPoint | null;
type AnyDataset = ChartDataset<keyof ChartTypeRegistry, ChartDataPoint[]>;

let isRegistered = false;

function ensureChartRegistration(): void {
  if (isRegistered) return;
  Chart.register(...registerables, Colors);
  isRegistered = true;
}

type ChartType = ChartTypeName;

export interface ChartConfig {
  type?: ChartType;
  renderer: ChartRendererName;
  title?: string;
  xLabel?: string;
  yLabel?: string;
  datasetLabel?: string;
  datasetBackgroundColor?: string;
  datasetBorderColor?: string;
}

type TypedChartConfig = ChartConfig & Required<Pick<ChartConfig, 'type'>>;

export interface ChartContext {
  results: Record<string, unknown>[];
  container: HTMLElement;
  config: ChartConfig;
}

export class ChartRenderer {
  private static liveCharts = new Set<Chart>();

  static cleanupContainer(container: HTMLElement): void {
    for (const chart of Array.from(this.liveCharts)) {
      if (container.contains(chart.canvas)) {
        this.destroyChart(chart);
      }
    }
  }

  static cleanup(): void {
    for (const chart of Array.from(this.liveCharts)) {
      this.destroyChart(chart);
    }
  }

  private static destroyChart(chart: Chart): void {
    this.liveCharts.delete(chart);
    chart.destroy();
  }

  static parseConfig(options?: Record<string, unknown>): ChartConfig {
    const config: ChartConfig = { renderer: parseEnumOption(options?.renderer, CHART_RENDERERS) ?? 'chartjs', type: parseEnumOption(options?.type, CHART_TYPES) };

    if (typeof options?.title === 'string') config.title = options.title;
    if (typeof options?.xlabel === 'string') config.xLabel = options.xlabel;
    if (typeof options?.ylabel === 'string') config.yLabel = options.ylabel;
    if (typeof options?.datasetlabel === 'string') config.datasetLabel = options.datasetlabel;
    if (typeof options?.datasetbackgroundcolor === 'string') config.datasetBackgroundColor = options.datasetbackgroundcolor;
    if (typeof options?.datasetbordercolor === 'string') config.datasetBorderColor = options.datasetbordercolor;

    return config;
  }

  static renderChart(context: ChartContext): void {
    const { results, container, config } = context;

    this.cleanupContainer(container);

    container.empty();
    ensureChartRegistration();

    if (!results.length) {
      container.createDiv({
        cls: 'vaultquery-empty',
        text: INFO_MESSAGES.NO_RESULTS
      });

      return;
    }

    this.validateResults(results, config);

    const canvas = container.createEl('canvas');

    canvas.addClass('vaultquery-chart-canvas');

    const chartData = this.prepareChartData(results, config);
    const chartConfig = this.createChartConfig(config, chartData);

    try {
      const chart = new Chart(canvas, chartConfig);

      this.liveCharts.add(chart);
    }
    catch (error) {
      BaseRenderer.renderError(container, {
        title: 'Chart Error',
        message: `Chart rendering failed: ${getErrorMessage(error)}`
      });
    }
  }

  private static validateResults(results: Record<string, unknown>[], config: ChartConfig): asserts config is TypedChartConfig {
    if (!config.type) {
      throw new Error(`Chart type required. Add config: with type: ${CHART_TYPES.join(', ')}.`);
    }

    const firstRow = results[0];

    if (config.type === 'scatter') {
      if (!('x' in firstRow) || !('y' in firstRow)) {
        throw new Error('Scatter charts require x and y columns.');
      }

      return;
    }

    if (!('label' in firstRow) || !('value' in firstRow)) {
      throw new Error('Charts require label and value columns (or x and y for scatter).');
    }
  }

  private static prepareChartData(results: Record<string, unknown>[], config: ChartConfig): ChartConfiguration['data'] {
    if (config.type === 'scatter') {
      return this.prepareScatterData(results, config);
    }

    const hasSeries = 'series' in results[0];

    if (hasSeries) {
      return this.prepareMultiSeriesData(results, config);
    }

    return this.prepareSingleSeriesData(results, config);
  }

  private static chartPoints(results: Record<string, unknown>[]): { x: number; y: number }[] {
    return results.flatMap(row => {
      const x = toFiniteNumber(row.x);
      const y = toFiniteNumber(row.y);

      return x === undefined || y === undefined ? [] : [{ x, y }];
    });
  }

  private static prepareScatterData(results: Record<string, unknown>[], config: ChartConfig): ChartConfiguration['data'] {
    const hasSeries = 'series' in results[0];

    if (hasSeries) {
      interface SeriesData {
        points: { x: number; y: number }[];
        backgroundColor?: string;
        borderColor?: string;
      }
      const seriesMap = new Map<string, SeriesData>();

      for (const row of results) {
        const seriesName = formatUnknownValue(row.series) || 'Unknown';

        let dataset = seriesMap.get(seriesName);

        if (!dataset) {
          dataset = {
            points: [],
            backgroundColor: formatUnknownValue(row.backgroundColor) || undefined,
            borderColor: formatUnknownValue(row.borderColor) || undefined
          };
          seriesMap.set(seriesName, dataset);
        }

        dataset.points.push(...this.chartPoints([row]));
      }

      return {
        datasets: Array.from(seriesMap.entries()).map(([seriesName, seriesData]) => {
          const dataset: AnyDataset = {
            label: seriesName,
            data: seriesData.points
          };

          if (seriesData.backgroundColor) {
            dataset.backgroundColor = seriesData.backgroundColor;
          }

          if (seriesData.borderColor) {
            dataset.borderColor = seriesData.borderColor;
          }

          return dataset;
        })
      };
    }

    const dataset: AnyDataset = {
      label: config.datasetLabel,
      data: this.chartPoints(results)
    };

    if (config.datasetBackgroundColor) {
      dataset.backgroundColor = config.datasetBackgroundColor;
    }

    if (config.datasetBorderColor) {
      dataset.borderColor = config.datasetBorderColor;
    }

    return {
      datasets: [dataset]
    };
  }

  private static prepareMultiSeriesData(results: Record<string, unknown>[], _config: ChartConfig): ChartConfiguration['data'] {
    const labelSet = new Set<string>();

    interface SeriesData {
      values: Map<string, number | null>;
      chartType?: ChartType;
      backgroundColor?: string;
      borderColor?: string;
    }
    const seriesMap = new Map<string, SeriesData>();

    for (const row of results) {
      const label = formatUnknownValue(row.label) || 'Unknown';
      const series = formatUnknownValue(row.series) || 'Unknown';
      const value = toFiniteNumber(row.value) ?? null;

      labelSet.add(label);

      let dataset = seriesMap.get(series);

      if (!dataset) {
        dataset = {
          values: new Map(),
          chartType: parseEnumOption(row.chartType, CHART_TYPES),
          backgroundColor: formatUnknownValue(row.backgroundColor) || undefined,
          borderColor: formatUnknownValue(row.borderColor) || undefined
        };
        seriesMap.set(series, dataset);
      }

      dataset.values.set(label, value);
    }

    const labels = Array.from(labelSet);

    const datasets: AnyDataset[] = Array.from(seriesMap.entries()).map(([seriesName, seriesData]) => {
      const dataset: AnyDataset = {
        label: seriesName,
        data: labels.map(label => seriesData.values.get(label) ?? null),
        borderWidth: 1
      };

      if (seriesData.chartType) {
        dataset.type = seriesData.chartType;
      }

      if (seriesData.backgroundColor) {
        dataset.backgroundColor = seriesData.backgroundColor;
      }

      if (seriesData.borderColor) {
        dataset.borderColor = seriesData.borderColor;
      }

      return dataset;
    });

    return { labels, datasets };
  }

  private static prepareSingleSeriesData(results: Record<string, unknown>[], config: ChartConfig): ChartConfiguration['data'] {
    const labels = results.map(row => formatUnknownValue(row.label) || 'Unknown');
    const data = results.map(row => toFiniteNumber(row.value) ?? null);

    const hasBackgroundColor = 'backgroundColor' in results[0];
    const hasBorderColor = 'borderColor' in results[0];

    const dataset: AnyDataset = {
      label: config.datasetLabel,
      data,
      borderWidth: 1
    };

    if (hasBackgroundColor) {
      dataset.backgroundColor = results.map(row => formatUnknownValue(row.backgroundColor));
    }
    else if (config.datasetBackgroundColor) {
      dataset.backgroundColor = config.datasetBackgroundColor;
    }

    if (hasBorderColor) {
      dataset.borderColor = results.map(row => formatUnknownValue(row.borderColor));
    }
    else if (config.datasetBorderColor) {
      dataset.borderColor = config.datasetBorderColor;
    }

    return {
      labels,
      datasets: [dataset]
    };
  }

  private static createChartConfig(config: TypedChartConfig, chartData: ChartConfiguration['data']): ChartConfiguration {
    const needsAxisLabels = ['bar', 'line', 'scatter'].includes(config.type);

    const datasets = chartData.datasets;
    const isMultiSeries = datasets.length > 1;
    const hasExplicitLabel = !!config.datasetLabel;
    const isPieOrDoughnut = config.type === 'pie' || config.type === 'doughnut';
    const showLegend = isMultiSeries || hasExplicitLabel || isPieOrDoughnut;

    const hasCustomColors = datasets.some(ds => 'backgroundColor' in ds || 'borderColor' in ds
    ) || config.datasetBackgroundColor || config.datasetBorderColor;

    const isMixedChart = datasets.some(ds => 'type' in ds && ds.type !== config.type);

    for (const dataset of datasets) {
      if (dataset.backgroundColor !== undefined && dataset.borderColor === undefined) {
        dataset.borderColor = dataset.backgroundColor;
      }

      if (isMixedChart && dataset.order === undefined) {
        dataset.order = (dataset.type ?? config.type) === 'line' ? 0 : 1;
      }
    }

    return {
      type: config.type,
      data: chartData,
      options: {
        responsive: true,
        maintainAspectRatio: true,
        ...(isMixedChart && {
          interaction: {
            mode: 'index',
            intersect: false
          }
        }),
        plugins: {
          title: {
            display: !!config.title,
            text: config.title
          },
          legend: {
            display: showLegend,
            ...(isMixedChart && { labels: { sort: (a, b) => (a.datasetIndex ?? 0) - (b.datasetIndex ?? 0) } })
          },
          colors: {
            enabled: !hasCustomColors,
            forceOverride: false
          },
          tooltip: {
            filter: (tooltipItem) => {
              return tooltipItem.raw !== null && tooltipItem.raw !== undefined;
            }
          }
        },
        ...(needsAxisLabels && (config.xLabel || config.yLabel) && {
          scales: {
            x: { title: { display: !!config.xLabel, text: config.xLabel } },
            y: { title: { display: !!config.yLabel, text: config.yLabel } }
          }
        })
      }
    };
  }
}
