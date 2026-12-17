import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { useTranslation } from 'react-i18next';
import type { HazardReport, SegmentAssessment } from '../types/kohra';
import { formatIST, formatNumber, formatVisibility, getRiskPalette } from '../utils/riskStyles';

const DEFAULT_OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

function getTileProviderConfig(): { url: string; attribution: string } {
  const configuredUrl = (import.meta.env.VITE_MAP_TILE_URL as string | undefined)?.trim();
  const configuredAttribution = (import.meta.env.VITE_MAP_TILE_ATTRIBUTION as string | undefined)?.trim();
  return {
    url: configuredUrl || DEFAULT_OSM_TILE_URL,
    attribution: configuredAttribution || DEFAULT_OSM_ATTRIBUTION,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface RouteMapProps {
  geometry?: Array<[number, number]>;
  segments?: SegmentAssessment[];
  hazards?: HazardReport[];
  selectedSegmentIndex?: number | null;
  highestRiskSegmentIndex?: number | null;
  focusTick?: number;
  onSelectSegment?: (idx: number) => void;
  onMapClick?: (lat: number, lon: number) => void;
  pickedPoint?: { lat: number; lon: number } | null;
  heightPx?: number;
}

export function RouteMap({
  geometry = [],
  segments = [],
  hazards = [],
  selectedSegmentIndex = null,
  highestRiskSegmentIndex = null,
  focusTick = 0,
  onSelectSegment,
  onMapClick,
  pickedPoint = null,
  heightPx = 430,
}: RouteMapProps) {
  const { t, i18n } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const pulseMarkerRef = useRef<L.Marker | null>(null);
  const segmentMarkersRef = useRef<Map<number, L.CircleMarker>>(new Map());
  const lastRouteKeyRef = useRef<string>('');
  const prevSelectionRef = useRef<number | null>(selectedSegmentIndex);
  const prevFocusTickRef = useRef<number>(focusTick);
  const tileLoadCountRef = useRef<number>(0);
  const tileErrorCountRef = useRef<number>(0);

  const [tileStatus, setTileStatus] = useState<'loading' | 'loaded' | 'error'>('loading');

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [23.5937, 78.9629],
      zoom: 5,
      zoomControl: true,
    });

    const { url, attribution } = getTileProviderConfig();
    const tileLayer = L.tileLayer(url, {
      attribution,
      maxZoom: 19,
      crossOrigin: true,
    });

    tileLayer.on('tileload', () => {
      tileLoadCountRef.current += 1;
      tileErrorCountRef.current = 0;
      setTileStatus('loaded');
    });

    tileLayer.on('tileerror', () => {
      tileErrorCountRef.current += 1;
      if (tileLoadCountRef.current === 0 || tileErrorCountRef.current >= 3) {
        setTileStatus('error');
      }
    });

    tileLayer.addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    tileLayerRef.current = tileLayer;
    layerGroupRef.current = group;

    const rafId = requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
    });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
          })
        : null;
    resizeObserver?.observe(containerRef.current);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      tileLayer.off();
      pulseMarkerRef.current?.remove();
      pulseMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const handler = (e: L.LeafletMouseEvent) => {
      if (onMapClick) {
        onMapClick(e.latlng.lat, e.latlng.lng);
      }
    };
    map.on('click', handler);
    return () => {
      map.off('click', handler);
    };
  }, [onMapClick]);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    segmentMarkersRef.current.clear();

    const boundsPoints: L.LatLngExpression[] = [];

    if (geometry.length > 1) {
      L.polyline(geometry, {
        color: '#102820',
        weight: 6.5,
        opacity: 0.62,
      }).addTo(group);

      const polyline = L.polyline(geometry, {
        color: '#2A6F5D',
        weight: 3.5,
        opacity: 0.95,
      }).addTo(group);
      boundsPoints.push(...geometry);

      if (segments.length > 1) {
        for (let i = 0; i < segments.length - 1; i++) {
          const a = segments[i];
          const b = segments[i + 1];
          const palette = getRiskPalette(a.risk_category);
          L.polyline(
            [
              [a.latitude, a.longitude],
              [b.latitude, b.longitude],
            ],
            {
              color: palette.hex,
              weight: 3.5,
              opacity: 0.78,
              dashArray: a.assessment_status === 'incomplete' ? '6 6' : undefined,
            },
          ).addTo(group);
        }
      }

      const first = geometry[0];
      const last = geometry[geometry.length - 1];
      const routeKey = `${geometry.length}:${first[0].toFixed(3)},${first[1].toFixed(3)}:${last[0].toFixed(3)},${last[1].toFixed(3)}`;
      if (boundsPoints.length > 0 && lastRouteKeyRef.current !== routeKey) {
        lastRouteKeyRef.current = routeKey;
        map.invalidateSize({ animate: false });
        map.fitBounds(polyline.getBounds(), { padding: [32, 32], maxZoom: 13 });
      }
    } else {
      lastRouteKeyRef.current = '';
    }

    const unavailableLabel = t('common.unavailable');
    const highestBadgeLabel = escapeHtml(t('risk.highestSegmentTitle'));
    const visLabel = escapeHtml(t('risk.visibilityTitle'));
    const tempLabel = escapeHtml(t('dashboard.temp'));
    const confLabel = escapeHtml(t('risk.confidenceTitle'));

    segments.forEach((seg) => {
      const palette = getRiskPalette(seg.risk_category);
      const isSelected = selectedSegmentIndex === seg.segment_index;
      const isHighest = highestRiskSegmentIndex !== null && seg.segment_index === highestRiskSegmentIndex;
      const marker = L.circleMarker([seg.latitude, seg.longitude], {
        radius: isSelected ? 10 : isHighest ? 9 : 7,
        color: isSelected ? '#F3EBDD' : isHighest ? '#C43737' : '#102820',
        weight: isSelected ? 3 : isHighest ? 2.5 : 2,
        fillColor: palette.hex,
        fillOpacity: 0.95,
      }).addTo(group);

      const visM = seg.factors?.visibility?.inputs_used?.visibility_m;
      const tempC = seg.factors?.weather?.inputs_used?.temperature_c;
      const catText = t(`risk.categories.${seg.risk_category}`, { defaultValue: seg.risk_category });
      const weatherDesc = seg.weather_description
        ? `<div style="color:#B9C9C2;">${escapeHtml(seg.weather_description)}</div>`
        : '';
      const highestBadge = isHighest
        ? `<div style="color:#D99A43;font-size:11px;font-weight:700;margin-bottom:4px;">${highestBadgeLabel}</div>`
        : '';

      const popupHtml = `
        <div style="min-width:215px;font-size:12px;line-height:1.45;">
          ${highestBadge}
          <div style="font-weight:700;color:#F3EBDD;margin-bottom:4px;">${escapeHtml(seg.label)}</div>
          <div style="color:${palette.hex};font-weight:700;margin-bottom:6px;">
            ${seg.risk_score !== null ? `${formatNumber(seg.risk_score, i18n.language)}/100 · ${escapeHtml(catText)}` : escapeHtml(t('risk.categories.Incomplete'))}
          </div>
          <div style="color:#B9C9C2;">${visLabel}: <strong style="color:#F3EBDD;">${escapeHtml(formatVisibility(visM, i18n.language, unavailableLabel))}</strong></div>
          ${weatherDesc}
          <div style="color:#B9C9C2;">${tempLabel}: <strong style="color:#F3EBDD;">${tempC !== null && tempC !== undefined ? `${formatNumber(tempC, i18n.language, 1)}°C` : escapeHtml(t('common.notApplicable'))}</strong></div>
          <div style="color:#B9C9C2;">${escapeHtml(t('timeline.etaLabel', { time: formatIST(seg.estimated_arrival_iso, i18n.language, unavailableLabel) }))}</div>
          <div style="color:#5B997C;margin-top:4px;font-size:11px;">${escapeHtml(seg.data_status)} · ${confLabel}: ${formatNumber(seg.confidence.overall_confidence, i18n.language)}/100</div>
        </div>
      `;
      marker.bindPopup(popupHtml);
      marker.on('click', () => {
        if (onSelectSegment) onSelectSegment(seg.segment_index);
      });
      segmentMarkersRef.current.set(seg.segment_index, marker);
      boundsPoints.push([seg.latitude, seg.longitude]);
    });

    hazards.forEach((hz) => {
      const hzColor =
        hz.severity === 'critical' || hz.severity === 'high'
          ? '#C43737'
          : hz.severity === 'moderate'
            ? '#CC6324'
            : '#D99A43';

      const marker = L.circleMarker([hz.latitude, hz.longitude], {
        radius: 8,
        color: '#F3EBDD',
        weight: 1.5,
        fillColor: hzColor,
        fillOpacity: 0.9,
      }).addTo(group);

      marker.bindPopup(`
        <div style="min-width:190px;font-size:12px;line-height:1.45;">
          <div style="font-weight:700;color:${hzColor};">${escapeHtml(hz.category)}</div>
          <div style="color:#F3EBDD;margin:4px 0;">${escapeHtml(hz.description)}</div>
          <div style="color:#B9C9C2;font-size:11px;">${escapeHtml(hz.severity.toUpperCase())} · ${escapeHtml(hz.location_label)}</div>
          <div style="color:#B9C9C2;font-size:11px;">${escapeHtml(formatIST(hz.reported_at, i18n.language, unavailableLabel))}</div>
        </div>
      `);
    });

    if (pickedPoint) {
      L.circleMarker([pickedPoint.lat, pickedPoint.lon], {
        radius: 9,
        color: '#D99A43',
        weight: 2.5,
        fillColor: '#D99A43',
        fillOpacity: 0.35,
      })
        .bindPopup(
          escapeHtml(
            t('map.selectedCoord', {
              lat: formatNumber(pickedPoint.lat, i18n.language, 4),
              lon: formatNumber(pickedPoint.lon, i18n.language, 4),
            }),
          ),
        )
        .addTo(group);
    }
  }, [geometry, segments, hazards, highestRiskSegmentIndex, pickedPoint, onSelectSegment, t, i18n.language]);

  // Highlight selected segment + non-interactive pulsing focus ring
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    segments.forEach((seg) => {
      const marker = segmentMarkersRef.current.get(seg.segment_index);
      if (!marker) return;
      const isSelected = selectedSegmentIndex === seg.segment_index;
      const isHighest = highestRiskSegmentIndex !== null && seg.segment_index === highestRiskSegmentIndex;
      marker.setStyle({
        radius: isSelected ? 10 : isHighest ? 9 : 7,
        color: isSelected ? '#F3EBDD' : isHighest ? '#C43737' : '#102820',
        weight: isSelected ? 3 : isHighest ? 2.5 : 2,
      });
    });

    // Update or clear non-interactive pulse ring
    if (pulseMarkerRef.current) {
      pulseMarkerRef.current.remove();
      pulseMarkerRef.current = null;
    }

    const activeSeg =
      selectedSegmentIndex !== null
        ? segments.find((s) => s.segment_index === selectedSegmentIndex)
        : undefined;

    if (activeSeg) {
      pulseMarkerRef.current = L.marker([activeSeg.latitude, activeSeg.longitude], {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: 'ks-map-pulse-icon',
          iconSize: [36, 36],
          iconAnchor: [18, 18],
          html: '<div class="ks-map-pulse-ring"></div>',
        }),
      }).addTo(map);
    }

    const selectionChanged = prevSelectionRef.current !== selectedSegmentIndex;
    const focusTriggered = prevFocusTickRef.current !== focusTick;
    prevSelectionRef.current = selectedSegmentIndex;
    prevFocusTickRef.current = focusTick;

    if (selectedSegmentIndex !== null && (selectionChanged || focusTriggered)) {
      const targetMarker = segmentMarkersRef.current.get(selectedSegmentIndex);
      if (activeSeg && targetMarker) {
        map.panTo([activeSeg.latitude, activeSeg.longitude], { animate: true });
        targetMarker.openPopup();
      }
    }
  }, [selectedSegmentIndex, highestRiskSegmentIndex, focusTick, segments]);

  const handleRetryTiles = () => {
    if (!tileLayerRef.current) return;
    tileErrorCountRef.current = 0;
    setTileStatus('loading');
    tileLayerRef.current.redraw();
  };

  return (
    <div className="ks-map-shell">
      <div className="ks-map-toolbar">
        <div className="ks-map-legend">
          <span className="ks-legend-item">
            <span className="ks-legend-dot" style={{ backgroundColor: '#1D684A' }} />
            {t('map.legendLow')}
          </span>
          <span className="ks-legend-item">
            <span className="ks-legend-dot" style={{ backgroundColor: '#D99A43' }} />
            {t('map.legendModerate')}
          </span>
          <span className="ks-legend-item">
            <span className="ks-legend-dot" style={{ backgroundColor: '#CC6324' }} />
            {t('map.legendHigh')}
          </span>
          <span className="ks-legend-item">
            <span className="ks-legend-dot" style={{ backgroundColor: '#C43737' }} />
            {t('map.legendVeryHigh')}
          </span>
          <span className="ks-legend-item">
            <span className="ks-legend-dot" style={{ backgroundColor: '#8A9A94' }} />
            {t('map.legendIncomplete')}
          </span>
        </div>
        <span style={{ fontSize: 11.5, color: 'var(--ks-ink-soft)' }}>
          {onMapClick ? t('map.clickHintPick') : t('map.clickHintSegment')}
        </span>
      </div>

      <div style={{ position: 'relative', width: '100%', height: heightPx }}>
        <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
        {tileStatus === 'error' && (
          <div
            role="status"
            style={{
              position: 'absolute',
              top: 12,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 500,
              maxWidth: '92%',
              backgroundColor: 'rgba(16, 40, 32, 0.94)',
              border: '1px solid rgba(217, 154, 67, 0.58)',
              borderRadius: 10,
              padding: '9px 14px',
              fontSize: 12.5,
              color: '#F3EBDD',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              boxShadow: '0 10px 24px rgba(16, 40, 32, 0.28)',
            }}
          >
            <span>{t('map.tilesError')}</span>
            <button
              type="button"
              onClick={handleRetryTiles}
              className="ks-btn ks-btn--primary ks-btn--sm"
            >
              {t('map.retryTiles')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
