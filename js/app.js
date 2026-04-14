import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import Map from 'ol/Map';
import View from 'ol/View';
import VectorLayer from 'ol/layer/Vector';
import Graticule from 'ol/layer/Graticule';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import { Fill, Stroke, Style } from 'ol/style';
import { defaults as defaultControls } from 'ol/control';
import Overlay from 'ol/Overlay';
import { transformExtent } from 'ol/proj';
import { buildStatsHtml, displayName } from './regionStats.js';
import { defaults as defaultInteractions } from 'ol/interaction';
import {
  enrichGeoJsonWithRelief,
  reliefFillColorAtlas,
  reliefHoverColorAtlas,
  reliefFillColorSurvey,
  reliefHoverColorSurvey,
} from './relief.js';
import '../css/maps.css';

const DATA_URL = 'data/rus-regions-simplified.geojson';

/** Больше отступ + шаг назад по зуму = карта дальше, РФ с полями по краям */
const FIT_PADDING_LEAFLET = [88, 88];
const FIT_PADDING_MAPLIBRE = { top: 116, bottom: 132, left: 120, right: 120 };
const FIT_PADDING_MAPCN = { top: 124, bottom: 142, left: 132, right: 132 };
const FIT_PADDING_OL = [56, 56, 56, 56];
const ZOOM_OUT_AFTER_FIT = 1;
const MIN_WEBGL_ZOOM = -1.25;
const ZOOM_OUT_AFTER_FIT_MAPLIBRE = 2.35;
const ZOOM_OUT_AFTER_FIT_MAPCN = 2.2;

function afterLayout() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

async function loadGeoJson() {
  const res = await fetch(DATA_URL);
  if (!res.ok) {
    throw new Error(`Не удалось загрузить ${DATA_URL}`);
  }
  return res.json();
}

function leafletStyle(feature) {
  return {
    color: 'rgba(255, 255, 255, 0.88)',
    weight: 0.65,
    lineCap: 'round',
    lineJoin: 'round',
    fillColor: reliefFillColorAtlas(feature.properties),
    fillOpacity: 0.82,
  };
}

function initLeaflet(container, geojson) {
  const russiaBounds = L.latLngBounds(L.latLng(41, 19), L.latLng(82, 180));

  const map = L.map(container, {
    zoomControl: true,
    attributionControl: false,
    dragging: false,
    touchZoom: false,
    doubleClickZoom: false,
    scrollWheelZoom: false,
    boxZoom: false,
    keyboard: false,
  });

  /** Сильная сторона Leaflet: растровая подложка + SVG-полигоны поверх */
  L.tileLayer(
    'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    {
      maxZoom: 20,
      subdomains: 'abcd',
    },
  ).addTo(map);

  const geoLayer = L.geoJSON(geojson, {
    className: 'leaflet-russia-geo leaflet-russia-atlas',
    smoothFactor: 1.15,
    style: leafletStyle,
    onEachFeature(feature, lyr) {
      lyr.bindPopup('', {
        closeButton: false,
        className: 'leaflet-popup--stats leaflet-popup--atlas',
      });
      lyr.on('mouseover', (e) => {
        e.target.setStyle({
          ...leafletStyle(feature),
          fillColor: reliefHoverColorAtlas(feature.properties),
          weight: 0.78,
        });
        e.target.setPopupContent(
          buildStatsHtml(feature.properties, { theme: 'atlas' }),
        );
        e.target.openPopup();
      });
      lyr.on('mouseout', (e) => {
        geoLayer.resetStyle(e.target);
        e.target.closePopup();
      });
    },
  }).addTo(map);

  map._geoLayer = geoLayer;

  function lockView() {
    map.invalidateSize();
    map.fitBounds(russiaBounds, { padding: FIT_PADDING_LEAFLET });
    const z = Math.max(map.getZoom() - ZOOM_OUT_AFTER_FIT, 2);
    map.setZoom(z);
    map.setMinZoom(Math.max(z - 1.2, 1));
    map.setMaxZoom(Math.min(z + 2.2, 12));
    map.setMaxBounds(map.getBounds());
  }

  lockView();
  map.__lockView = lockView;
  return map;
}

function initMapLibre(container, geojson) {
  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      light: {
        anchor: 'viewport',
        color: '#d8dfe9',
        intensity: 0.42,
      },
      sources: {},
      layers: [
        {
          id: 'bg',
          type: 'background',
          paint: { 'background-color': '#0c1018' },
        },
      ],
    },
    center: [99, 65],
    zoom: 2,
    minZoom: MIN_WEBGL_ZOOM,
    maxZoom: 12,
    /* Без наклона: при pitch > 0 видна только часть «плоскости» карты — РФ и hillshade обрезаются */
    pitch: 0,
    bearing: 0,
    attributionControl: false,
    dragPan: false,
    scrollZoom: false,
    boxZoom: false,
    dragRotate: false,
    keyboard: false,
    doubleClickZoom: false,
    touchZoomRotate: false,
    touchPitch: false,
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');

  const popup = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    className: 'maplibre-popup--stats maplibre-popup--gl',
  });

  map.on('load', () => {
    /** AWS Terrain Tiles (Terrarium) — hillshade как «рельефная подсветка» под 3D */
    map.addSource('dem', {
      type: 'raster-dem',
      tiles: [
        'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
      ],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 15,
    });

    map.addLayer({
      id: 'hillshade',
      type: 'hillshade',
      source: 'dem',
      paint: {
        'hillshade-exaggeration': 0.4,
        'hillshade-illumination-direction': 315,
        'hillshade-illumination-anchor': 'viewport',
        'hillshade-shadow-color': '#0a0c10',
        'hillshade-highlight-color': '#8ab0d4',
        'hillshade-accent-color': '#2a3a4a',
      },
    });

    map.addSource('rus', {
      type: 'geojson',
      data: geojson,
      generateId: true,
    });

    map.addLayer({
      id: 'rus-extrusion',
      type: 'fill-extrusion',
      source: 'rus',
      paint: {
        'fill-extrusion-color': [
          'case',
          ['boolean', ['feature-state', 'hover'], false],
          '#c9a87a',
          [
            'interpolate',
            ['linear'],
            ['get', 'relief'],
            0,
            '#9eb0c8',
            0.5,
            '#6b7f9a',
            1,
            '#3d4a5c',
          ],
        ],
        'fill-extrusion-height': ['*', ['get', 'relief_height'], 1.04],
        'fill-extrusion-base': 0,
        'fill-extrusion-opacity': 0.9,
      },
    });

    map.addLayer({
      id: 'rus-line-halo',
      type: 'line',
      source: 'rus',
      paint: {
        'line-color': 'rgba(70, 90, 115, 0.35)',
        'line-width': 3.5,
        'line-blur': 2,
        'line-opacity': 0.55,
      },
    });

    map.addLayer({
      id: 'rus-line',
      type: 'line',
      source: 'rus',
      paint: {
        'line-color': 'rgba(230, 235, 242, 0.88)',
        'line-width': 0.75,
        'line-opacity': 1,
      },
    });

    /** Прямоугольник обзора РФ (без учёта островов за 180°); чуть расширяем для полей в кадре */
    const russiaFit = new maplibregl.LngLatBounds([19, 41], [180, 82]);
    const sw = russiaFit.getSouthWest();
    const ne = russiaFit.getNorthEast();
    const maxBoundsPadded = new maplibregl.LngLatBounds(
      [Math.max(sw.lng - 2, -180), Math.max(sw.lat - 1, 35)],
      [Math.min(ne.lng + 1, 180), Math.min(ne.lat + 1.5, 85)],
    );

    function lockMapLibreView() {
      map.resize();
      map.fitBounds(russiaFit, {
        padding: FIT_PADDING_MAPLIBRE,
        duration: 0,
        maxZoom: 12,
      });
      const zl = Math.max(
        map.getZoom() - ZOOM_OUT_AFTER_FIT_MAPLIBRE,
        MIN_WEBGL_ZOOM,
      );
      map.setZoom(zl);
      map.setMaxBounds(maxBoundsPadded);
      map.setMaxZoom(22);
      map.setMinZoom(Math.max(zl - 1.1, MIN_WEBGL_ZOOM));
      map.setMaxZoom(Math.min(zl + 2.1, 12));
    }

    lockMapLibreView();
    map.__lockView = lockMapLibreView;

    let hoveredId = null;

    map.on('mousemove', 'rus-extrusion', (e) => {
      map.getCanvas().style.cursor = 'pointer';
      if (!e.features?.length) return;
      const f = e.features[0];
      const id = f.id;
      if (hoveredId !== null && hoveredId !== id) {
        map.setFeatureState({ source: 'rus', id: hoveredId }, { hover: false });
      }
      hoveredId = id;
      if (hoveredId !== undefined) {
        map.setFeatureState({ source: 'rus', id: hoveredId }, { hover: true });
      }
      const props = f.properties;
      popup
        .setLngLat(e.lngLat)
        .setHTML(buildStatsHtml(props, { theme: 'gl' }))
        .addTo(map);
    });

    map.on('mouseleave', 'rus-extrusion', () => {
      map.getCanvas().style.cursor = '';
      if (hoveredId !== null) {
        map.setFeatureState({ source: 'rus', id: hoveredId }, { hover: false });
      }
      hoveredId = null;
      popup.remove();
    });
  });

  return map;
}

function initMapCn(container, geojson) {
  const map = new maplibregl.Map({
    container,
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [99, 65],
    zoom: 2,
    minZoom: MIN_WEBGL_ZOOM,
    maxZoom: 12,
    pitch: 0,
    bearing: 0,
    attributionControl: false,
    dragPan: false,
    scrollZoom: false,
    boxZoom: false,
    dragRotate: false,
    keyboard: false,
    doubleClickZoom: false,
    touchZoomRotate: false,
    touchPitch: false,
  });
  map.addControl(
    new maplibregl.NavigationControl({ showCompass: false }),
    'top-left',
  );

  const popup = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    className: 'maplibre-popup--stats maplibre-popup--mapcn',
  });

  map.on('load', () => {
    map.addSource('rus-mapcn', {
      type: 'geojson',
      data: geojson,
      generateId: true,
    });

    map.addLayer({
      id: 'rus-mapcn-fill',
      type: 'fill',
      source: 'rus-mapcn',
      paint: {
        'fill-color': [
          'case',
          ['boolean', ['feature-state', 'hover'], false],
          '#9bb9d1',
          [
            'interpolate',
            ['linear'],
            ['get', 'relief'],
            0,
            '#f1f5f8',
            0.55,
            '#c4d6e3',
            1,
            '#9bb3c7',
          ],
        ],
        'fill-opacity': 0.84,
      },
    });

    map.addLayer({
      id: 'rus-mapcn-line',
      type: 'line',
      source: 'rus-mapcn',
      paint: {
        'line-color': 'rgba(58, 77, 102, 0.8)',
        'line-width': 0.85,
        'line-opacity': 0.95,
      },
    });

    const russiaFit = new maplibregl.LngLatBounds([19, 41], [180, 82]);
    const sw = russiaFit.getSouthWest();
    const ne = russiaFit.getNorthEast();
    const maxBoundsPadded = new maplibregl.LngLatBounds(
      [Math.max(sw.lng - 2, -180), Math.max(sw.lat - 1, 35)],
      [Math.min(ne.lng + 1, 180), Math.min(ne.lat + 1.5, 85)],
    );

    function lockMapCnView() {
      map.resize();
      map.fitBounds(russiaFit, {
        padding: FIT_PADDING_MAPCN,
        duration: 0,
        maxZoom: 12,
      });
      const zl = Math.max(
        map.getZoom() - ZOOM_OUT_AFTER_FIT_MAPCN,
        MIN_WEBGL_ZOOM,
      );
      map.setZoom(zl);
      map.setMaxBounds(maxBoundsPadded);
      map.setMaxZoom(22);
      map.setMinZoom(Math.max(zl - 1.2, MIN_WEBGL_ZOOM));
      map.setMaxZoom(Math.min(zl + 2.4, 12));
    }

    lockMapCnView();
    map.__lockView = lockMapCnView;

    let hoveredId = null;

    map.on('mousemove', 'rus-mapcn-fill', (e) => {
      map.getCanvas().style.cursor = 'pointer';
      if (!e.features?.length) return;
      const f = e.features[0];
      const id = f.id;
      if (hoveredId !== null && hoveredId !== id) {
        map.setFeatureState({ source: 'rus-mapcn', id: hoveredId }, { hover: false });
      }
      hoveredId = id;
      if (hoveredId !== undefined) {
        map.setFeatureState({ source: 'rus-mapcn', id: hoveredId }, { hover: true });
      }
      popup
        .setLngLat(e.lngLat)
        .setHTML(buildStatsHtml(f.properties, { theme: 'atlas' }))
        .addTo(map);
    });

    map.on('mouseleave', 'rus-mapcn-fill', () => {
      map.getCanvas().style.cursor = '';
      if (hoveredId !== null) {
        map.setFeatureState({ source: 'rus-mapcn', id: hoveredId }, { hover: false });
      }
      hoveredId = null;
      popup.remove();
    });
  });

  return map;
}

function initOpenLayers(container, geojson) {
  const format = new GeoJSON();
  const features = format.readFeatures(geojson, {
    dataProjection: 'EPSG:4326',
    featureProjection: 'EPSG:3857',
  });

  const strokeHalo = new Stroke({
    color: 'rgba(35, 52, 44, 0.22)',
    width: 3,
    lineJoin: 'round',
    lineCap: 'round',
  });
  const strokeOutline = new Stroke({
    color: 'rgba(255, 255, 255, 0.82)',
    width: 0.72,
    lineJoin: 'round',
    lineCap: 'round',
  });
  const strokeOutlineHover = new Stroke({
    color: 'rgba(255, 255, 255, 0.94)',
    width: 0.88,
    lineJoin: 'round',
    lineCap: 'round',
  });

  function olStylesForFeature(feature, hover) {
    const props = feature.getProperties();
    const fillColor = hover
      ? reliefHoverColorSurvey(props)
      : reliefFillColorSurvey(props);
    const fill = new Fill({ color: fillColor });
    const outline = hover ? strokeOutlineHover : strokeOutline;
    return [
      new Style({ stroke: strokeHalo, zIndex: 0 }),
      new Style({ fill, stroke: outline, zIndex: 1 }),
    ];
  }

  features.forEach((f) => {
    f.setStyle(olStylesForFeature(f, false));
  });

  const source = new VectorSource({ features });
  const layer = new VectorLayer({
    source,
    renderBuffer: 12,
    zIndex: 2,
  });

  /** Сетка меридианов/параллелей — типичный приём OpenLayers для картографической сетки */
  const graticule = new Graticule({
    strokeStyle: new Stroke({
      color: 'rgba(42, 62, 52, 0.12)',
      width: 0.55,
      lineDash: [2, 4],
    }),
    targetSize: 88,
    maxLines: 100,
    zIndex: 0,
  });

  const overlayEl = document.createElement('div');
  overlayEl.className = 'ol-popup ol-popup--survey';
  const overlay = new Overlay({
    element: overlayEl,
    positioning: 'bottom-center',
    offset: [0, -6],
    autoPan: false,
  });

  const map = new Map({
    target: container,
    layers: [graticule, layer],
    overlays: [overlay],
    controls: defaultControls({ zoom: true, attribution: false }),
    interactions: defaultInteractions({
      altShiftDragRotate: false,
      doubleClickZoom: false,
      dragPan: false,
      keyboard: false,
      mouseWheelZoom: false,
      pinchRotate: false,
      pinchZoom: false,
      shiftDragZoom: false,
    }),
    view: new View({ zoom: 2 }),
  });

  const russiaExtent3857 = transformExtent(
    [19, 41, 180, 82],
    'EPSG:4326',
    'EPSG:3857',
  );

  function lockOlView() {
    map.updateSize();
    const view = map.getView();
    view.fit(russiaExtent3857, {
      padding: FIT_PADDING_OL,
      maxZoom: 12,
    });
    const zo = Math.max(view.getZoom() - ZOOM_OUT_AFTER_FIT, 2);
    view.setZoom(zo);
    view.setMinZoom(Math.max(zo - 1.2, 1));
    view.setMaxZoom(Math.min(zo + 2.2, 12));
  }

  lockOlView();
  map.__lockView = lockOlView;

  map.on('pointermove', (evt) => {
    let hovered = null;
    map.forEachFeatureAtPixel(
      evt.pixel,
      (feature) => {
        hovered = feature;
        return true;
      },
      { hitTolerance: 2 },
    );
    if (hovered) {
      const props = hovered.getProperties();
      features.forEach((f) =>
        f.setStyle(olStylesForFeature(f, f === hovered)),
      );
      overlay.setPosition(evt.coordinate);
      overlayEl.innerHTML = buildStatsHtml(props, { theme: 'survey' });
    } else {
      features.forEach((f) => f.setStyle(olStylesForFeature(f, false)));
      overlay.setPosition(undefined);
    }
  });

  return map;
}

function showError(message) {
  const el = document.getElementById('load-error');
  if (el) {
    el.textContent = message;
    el.hidden = false;
  }
}

async function main() {
  await afterLayout();

  let geojson;
  try {
    geojson = await loadGeoJson();
  } catch (e) {
    showError(e.message || String(e));
    return;
  }

  enrichGeoJsonWithRelief(geojson);

  const leafletMap = initLeaflet(
    document.getElementById('map-leaflet'),
    geojson,
  );
  const maplibreMap = initMapLibre(
    document.getElementById('map-maplibre'),
    geojson,
  );
  const mapcnMap = initMapCn(
    document.getElementById('map-mapcn'),
    geojson,
  );
  const olMap = initOpenLayers(
    document.getElementById('map-openlayers'),
    geojson,
  );

  const refitAll = () => {
    leafletMap.__lockView?.();
    maplibreMap.__lockView?.();
    mapcnMap.__lockView?.();
    olMap.__lockView?.();
  };

  requestAnimationFrame(() => {
    refitAll();
    setTimeout(refitAll, 100);
  });

  const sample = geojson.features[0]?.properties;
  if (sample) {
    const el = document.getElementById('data-sample');
    if (el) el.textContent = displayName(sample);
  }
}

main();
