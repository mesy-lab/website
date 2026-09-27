import React from "react";
import { ArrowDown, ArrowRight, ArrowUpRight, Anchor, Bot, ScanLine, Workflow, Play, Image as ImageIcon } from "lucide-react";
import archive from "../data/galleryArchive.json";
import imported from "../data/galleryImported.json";
import { mergeGalleryPosts } from "../data/gallery-posts.js";
import { howWeWorkStages } from "../data/howWeWork.js";
import "./home-page.css";

const latestPosts = mergeGalleryPosts(archive, imported).slice(0, 3);
const fieldIcons = { marine: Anchor, mobile: Bot, perception: ScanLine, digital: Workflow };
const fieldNames = { marine: "Marine Robotics", mobile: "Mobile Robotics", perception: "Robust Perception", digital: "Digital Engineering" };
const categories = { news: "News", award: "Award", conference: "Conference", publication: "Publication", "lab-life": "Lab Life" };

function HomeImage({ src, alt, className = "", ...props }) {
  const [failed, setFailed] = React.useState(false);
  return <span className={`home-image ${className}`}>
    {src && !failed ? <img src={src} alt={alt} onError={() => setFailed(true)} {...props} /> :
      <span className="home-image-fallback"><ImageIcon aria-hidden="true" /><span>MESY LAB</span></span>}
  </span>;
}

function ResearchSpotlight({ areas, withBase }) {
  const videos = areas.filter((area) => area.videoId);
  const [selected, setSelected] = React.useState(videos[0].id);
  const [playing, setPlaying] = React.useState(false);
  const area = videos.find((item) => item.id === selected);
  return <div className="home-spotlight">
    <div className="home-spotlight-label"><span>RESEARCH IN MOTION</span><span>MESY LAB / {area.number}</span></div>
    <div className="home-film">
      {playing ? <iframe key={area.videoId} title={`${area.videoTitle} — MESY Lab`}
        src={`https://www.youtube-nocookie.com/embed/${area.videoId}?autoplay=1&rel=0`}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" /> :
        <button type="button" className="home-film-poster" onClick={() => setPlaying(true)} aria-label={`Play ${area.videoTitle}`}>
          <HomeImage key={area.videoId} src={`https://i.ytimg.com/vi/${area.videoId}/hqdefault.jpg`} alt="" fetchPriority="high" />
          <span className="home-film-shade" />
          <span className="home-play"><Play size={24} fill="currentColor" aria-hidden="true" /></span>
          <span className="home-film-caption"><span>FEATURED RESEARCH</span><strong>{area.videoTitle}</strong></span>
        </button>}
    </div>
    <div className="home-film-controls" role="group" aria-label="Choose a research video">
      {videos.map((item) => <button type="button" key={item.id} aria-pressed={selected === item.id}
        onClick={() => { setSelected(item.id); setPlaying(false); }}><span>{item.number}</span>{fieldNames[item.id]}</button>)}
    </div>
    <div className="home-film-footer"><a href={withBase(area.href)}>Explore this research <ArrowRight size={14} aria-hidden="true" /></a>
      <a href={`https://www.youtube.com/watch?v=${area.videoId}`} target="_blank" rel="noopener noreferrer">YouTube <ArrowUpRight size={14} aria-hidden="true" /></a></div>
  </div>;
}

export default function HomePage({ researchAreas, withBase }) {
  return <div className="home-page">
    <section className="home-hero" aria-labelledby="home-title">
      <div className="home-shell home-hero-grid">
        <div className="home-hero-copy">
          <p className="home-kicker"><span /> HANYANG UNIVERSITY ERICA</p>
          <p className="home-lab-name">Mechatronics System Laboratory</p>
          <h1 id="home-title">Engineering<br />motion.<br /><em>Enabling possibility.</em></h1>
          <p className="home-intro">From mechanisms to intelligent machines.<br />We connect design, control, and perception to build robotic systems for the real world.</p>
          <div className="home-actions"><a className="home-button home-button-light" href={withBase("/research")}>Explore our research <ArrowUpRight size={18} aria-hidden="true" /></a>
            <a className="home-quiet-link" href={withBase("/members")}>Meet the people <ArrowRight size={17} aria-hidden="true" /></a></div>
        </div>
        <ResearchSpotlight areas={researchAreas} withBase={withBase} />
      </div>
      <div className="home-shell home-hero-foot"><span>MECHANISM · DYNAMICS · CONTROL · PERCEPTION</span><a href="#home-research">Discover MESY Lab <ArrowDown size={15} aria-hidden="true" /></a></div>
    </section>

    <a className="home-announcement" href={withBase("/contact")}><div className="home-shell"><span className="home-announcement-tag">JOIN MESY LAB</span><span lang="ko">함께 도전하고 성장할 석·박사과정 대학원생 모집</span><span className="home-announcement-action">Contact the lab <ArrowUpRight size={17} aria-hidden="true" /></span></div></a>

    <section className="home-section home-shell" id="home-research" aria-labelledby="home-research-title">
      <div className="home-section-heading"><div><p className="home-eyebrow">01 / OUR RESEARCH</p><h2 id="home-research-title">Built for the challenges<br />beyond the lab.</h2></div><p>Four connected research areas.<br />One approach: understand the system,<br />build it, and put it to the test.</p></div>
      <div className="home-fields">{researchAreas.map((area) => { const Icon = fieldIcons[area.id]; return <a className="home-field" key={area.id} href={withBase(area.href)}>
        <div className="home-field-top"><Icon size={29} strokeWidth={1.4} aria-hidden="true" /><span>{area.number}</span></div>
        <h3>{area.title}</h3><p>{area.navDescription}</p><div className="home-field-bottom"><span>Explore research</span><ArrowUpRight size={20} aria-hidden="true" /></div>
      </a>; })}</div>
    </section>

    <section className="home-method" aria-labelledby="home-method-title"><div className="home-shell home-section">
      <div className="home-section-heading"><div><p className="home-eyebrow">02 / HOW WE WORK</p><h2 id="home-method-title">Ideas become systems.<br />Experiments move them forward.</h2></div><a className="home-text-link" href={withBase("/how-we-work")}>Inside our process <ArrowUpRight size={19} aria-hidden="true" /></a></div>
      <div className="home-process">{howWeWorkStages.map((stage) => <a key={stage.id} href={withBase(`/how-we-work#${stage.id}`)}><div className="home-process-top"><span>{stage.number}</span><ArrowRight size={21} aria-hidden="true" /></div><h3>{stage.title}</h3><p>{stage.subtitle}</p></a>)}</div>
      <p className="home-method-note"><span aria-hidden="true">↳</span> Every experiment informs the next design.</p>
    </div></section>

    {latestPosts.length > 0 && <section className="home-section home-shell" aria-labelledby="home-news-title">
      <div className="home-section-heading"><div><p className="home-eyebrow">03 / LIFE AT MESY</p><h2 id="home-news-title">People. Progress. Perspectives.</h2></div><a className="home-text-link" href={withBase("/gallery-news")}>Gallery & News <ArrowUpRight size={19} aria-hidden="true" /></a></div>
      <div className="home-news-grid">{latestPosts.map((post) => { const photo = post.media?.find((item) => item.type === "image"); return <a className="home-news" href={withBase(`/gallery-news#${post.id}`)} key={post.id}>
        <HomeImage src={photo ? withBase(photo.src) : null} alt={photo?.alt || ""} loading="lazy" />
        <div className="home-news-meta"><span>{categories[post.category] || post.category}</span><time dateTime={post.date}>{post.date.replaceAll("-", ".")}</time></div>
        <h3 lang="ko">{post.title}</h3><span className="home-news-link">Read the story <ArrowUpRight size={17} aria-hidden="true" /></span>
      </a>; })}</div>
    </section>}

    <section className="home-join" aria-labelledby="home-join-title"><div className="home-shell home-join-grid"><div><p className="home-eyebrow">YOUR NEXT CHAPTER</p><h2 id="home-join-title">Build what<br />comes next.</h2></div><div className="home-join-copy"><p lang="ko">새로운 문제에 도전하며<br />함께 성장할 대학원생을 기다립니다.</p><p lang="ko">로봇·메카트로닉스 연구에 대한 열정과 도전정신을 갖춘<br className="home-desktop-break" /> 우수한 석·박사과정 대학원생을 모집합니다.</p><div className="home-actions"><a className="home-button home-button-light" href={withBase("/contact")}>Join MESY Lab <ArrowUpRight size={18} aria-hidden="true" /></a><a className="home-quiet-link" href={withBase("/contact")}>Get in touch <ArrowRight size={17} aria-hidden="true" /></a></div></div></div></section>
  </div>;
}
