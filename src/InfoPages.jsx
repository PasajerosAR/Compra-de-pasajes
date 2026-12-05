import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import heroBus from './assets/bus-hero.webp';

import bsas from './assets/destinos/buenos-aires.webp';
import cordoba from './assets/destinos/cordoba.webp';
import rosario from './assets/destinos/rosario.webp';
import santaFe from './assets/destinos/santa-fe.webp';
import parana from './assets/destinos/parana.webp';

const PHOTOS = { 'buenos aires': bsas, cordoba, rosario, 'santa fe': santaFe, parana };
const norm = (value) => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
export const destinationPhoto = (name) => Object.entries(PHOTOS).find(([key]) => { const n = norm(name); return n === key || n.startsWith(`${key} `) || n.startsWith(`${key},`) || n.startsWith(`${key}(`); })?.[1] ?? null;

function PageHero({ title, children, className = '', style }) {
  return <section className={`info-hero ${className}`} style={style}><div className="info-hero-inner"><h1>{title}</h1>{children && <p>{children}</p>}</div></section>;
}

// Tarjetas de destinos: foto si la tenemos, si no un fondo de marca con el nombre.
export function DestinationCards({ places, limit, onPick, Icon }) {
  const list = (limit ? places.slice(0, limit) : places);
  const fewerThanFive = list.length < 5;
  return <div className={`destination-grid${fewerThanFive ? ' fewer-than-five' : ''}`}>{list.map((place) => {
    const photo = destinationPhoto(place.place_name);
    return <button key={place.place_id} className="destination-card" style={photo ? { backgroundImage: `url(${photo})` } : undefined} onClick={() => onPick(place)}>
      <span className="destination-name"><Icon name="pin" size={18} />{place.place_name}</span>
      <span className="destination-go"><Icon name="arrow" size={16} /></span>
    </button>;
  })}</div>;
}

export function DestinationsPage({ children }) {
  return <>
    <PageHero
      title={<>Tu próximo viaje, <em>más cerca</em></>}
      className="destinations-hero"
      style={{ '--hero-image': `url(${heroBus})` }}
    >
      Compra fácil, viajá tranquilo
    </PageHero>
    <section className="info-body destinations-page">{children}</section>
  </>;
}

export function FollowPage({ trips, loading, onTrack, formatTime, formatDate, departureDay, Icon }) {
  const live = trips.filter((trip) => trip.in_transit);
  const next = trips.filter((trip) => !trip.in_transit).slice(0, 8);
  const row = (trip) => <article key={trip.trip_id} className="follow-row">
    <div><strong>{formatTime(trip.scheduled_departure)}</strong><span>{formatDate(departureDay(trip))}</span></div>
    <div className="follow-route"><b>{trip.from_stop_name} <Icon name="arrow" size={15} /> {trip.to_stop_name}</b><span>{trip.company_name}</span></div>
    {trip.in_transit && <em className="follow-live">En viaje</em>}
    <button className="button button-primary" onClick={() => onTrack(trip.trip_id)}>Seguir unidad</button>
  </article>;
  return <>
    <PageHero title="Seguimiento de viajes">Mirá dónde está la unidad y a qué hora llega a cada parada.</PageHero>
    <section className="info-body">
      {loading && <p className="info-empty">Buscando viajes...</p>}
      {!loading && live.length > 0 && <><h2>Viajando ahora</h2><div className="follow-list">{live.map(row)}</div></>}
      {!loading && live.length === 0 && <p className="info-empty">Ahora no hay unidades en viaje. Mirá las próximas salidas.</p>}
      {!loading && next.length > 0 && <><h2>Próximas salidas</h2><div className="follow-list">{next.map(row)}</div></>}
      <p className="info-note">Si ya compraste, también podés seguir tu viaje desde “Mis pasajes”.</p>
    </section>
  </>;
}

const FAQ = [
  ['¿Cómo compro un pasaje?', 'Entrá a “Destinos”, filtrá por origen, destino, fecha y empresa, seleccioná el viaje, elegí tus asientos, completá los datos de cada pasajero y pagá con Mercado Pago. Necesitás una cuenta para comprar.'],
  ['¿Cómo elijo mi asiento?', 'Después de seleccionar el viaje ves el plano de la unidad. Los asientos libres se pueden tocar; los ocupados no. Podés elegir hasta 4 asientos por compra.'],
  ['¿Cómo recibo mi pasaje?', 'Tu pasaje queda en “Mis pasajes”, con su código QR, y lo podés imprimir en PDF. Cuando el envío por correo esté activo, también te llega por mail.'],
  ['¿Cómo sigo mi viaje?', 'En “Seguimiento” elegís el viaje y ves la posición de la unidad y la hora estimada en cada parada. Solo hay posición cuando el conductor inició el servicio.'],
  ['¿Puedo cancelar o cambiar un pasaje?', 'Las condiciones de cancelación y devolución las define cada empresa. Consultalas con la empresa que presta el servicio.'],
  ['¿Con quién hago un reclamo?', 'Los reclamos por el servicio de transporte se hacen directamente con la empresa que lo presta. pasajeros.ar es una plataforma de venta de pasajes y no interviene en esos reclamos. Los datos de contacto de cada empresa están en “Contacto” y en tus pasajes.'],
  ['¿Cómo funcionan los abonos?', 'Un abono es un paquete de viajes para un tramo, válido en los dos sentidos y con vencimiento. Cada viaje se reserva desde la búsqueda con “Usar 1 viaje del abono”.']
];

export function FaqPage({ Icon }) {
  const [open, setOpen] = useState(0);
  return <>
    <PageHero title="Preguntas Frecuentes">Respuestas rápidas sobre cómo comprar, viajar y reclamar.</PageHero>
    <section className="info-body faq-list">
      {FAQ.map(([question, answer], index) => <div key={question} className={open === index ? 'faq-item open' : 'faq-item'}>
        <button aria-expanded={open === index} onClick={() => setOpen(open === index ? -1 : index)}>{question}<Icon name="arrow" size={18} /></button>
        {open === index && <p>{answer}</p>}
      </div>)}
    </section>
  </>;
}

export function ContactPage({ Icon }) {
  const [rows, setRows] = useState(null);
  useEffect(() => { void supabase.rpc('public_company_contacts').then(({ data }) => setRows(data ?? [])); }, []);
  const place = (c) => [c.address, c.city, c.province].filter(Boolean).join(', ');
  return <>
    <PageHero title="Contacto">Los reclamos por el servicio de transporte se hacen directamente con la empresa que lo presta. pasajeros.ar es una plataforma de venta de pasajes y no interviene en esos reclamos.</PageHero>
    <section className="info-body">
      <h2>Datos de contacto de las empresas</h2>
      {rows === null && <p className="info-empty">Cargando...</p>}
      {rows?.length === 0 && <p className="info-empty">Todavía no hay empresas cargadas.</p>}
      <div className="contact-grid">{(rows ?? []).map((c) => <article key={c.company_id} className="contact-card">
        <h3>Empresa {c.company_name}</h3>
        {place(c) ? <p><Icon name="pin" size={16} />{place(c)}</p> : null}
        {c.contact_email ? <p><Icon name="mail" size={16} /><a href={`mailto:${c.contact_email}`}>{c.contact_email}</a></p> : null}
        {c.contact_phone ? <p><Icon name="headset" size={16} />{c.contact_phone}</p> : null}
        {!place(c) && !c.contact_email && !c.contact_phone && <p className="info-empty">Esta empresa todavía no cargó sus datos de contacto.</p>}
      </article>)}</div>
    </section>
  </>;
}
