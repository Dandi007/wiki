/** html-interactive v1。源码只进入 sandbox srcdoc，不进入 Wiki DOM。 */
(() => {
  const frames = new Map();
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";
  const bootstrap = `<script>(()=>{
    let failed=false,last=0;
    const send=(type,extra={})=>parent.postMessage({channel:'wiki-interactive-v1',type,...extra},'*');
    addEventListener('error',()=>{failed=true;send('error')});
    addEventListener('unhandledrejection',()=>{failed=true;send('error')});
    addEventListener('load',()=>{
      if(!failed)send('ready');
      const resize=()=>{const height=Math.ceil(document.body.getBoundingClientRect().height+24);if(height!==last){last=height;send('resize',{height})}};
      new ResizeObserver(resize).observe(document.body);resize();
    });
  })();<\/script>`;

  /**
   * 沙箱文档自己的一份样式。**底色与文字色从宿主主题取**——
   * 写死 `#222` 的后果是暗色阅读页里嵌着一块白底黑字的亮块，
   * 而这一块是正文的一部分，不该比正文更刺眼。
   */
  function themeCss() {
    const cs = getComputedStyle(document.documentElement);
    const fg = cs.getPropertyValue("--fg").trim() || "#222";
    const bg = cs.getPropertyValue("--bg-elev").trim() || "transparent";
    const line = cs.getPropertyValue("--line").trim() || "#ddd";
    const dark = document.documentElement.dataset.theme === "dark";
    return `html{color-scheme:${dark ? "dark" : "light"}}body{margin:12px;font:16px/1.5 system-ui,sans-serif;color:${fg};background:${bg}}svg,canvas{max-width:100%}*{box-sizing:border-box}hr{border:0;border-top:1px solid ${line}}`;
  }

  function mount(block) {
    if(block.dataset.interactiveMounted)return;
    block.dataset.interactiveMounted='true';
    const source=block.querySelector('.interactive-source'),host=block.querySelector('.interactive-host'),status=block.querySelector('.interactive-status');
    if(!source||!host||!status)return;
    const frame=document.createElement('iframe');
    frame.title='正文交互图';
    frame.setAttribute('sandbox','allow-scripts');
    frame.setAttribute('referrerpolicy','no-referrer');
    frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'");
    // CSP 在所有作者内容之前生效；不允许同源权限、外部脚本、嵌套 frame 或网络 API。
    frame.srcdoc=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeCss()}</style>${bootstrap}</head><body>${source.textContent}</body></html>`;
    host.append(frame);
    const record={frame,status,failed:false,timer:setTimeout(()=>{status.textContent='交互图尚未就绪，可展开源码查看。'},10000)};
    frames.set(frame.contentWindow,record);
    status.textContent='交互图加载中…';
  }
  addEventListener('message',event=>{
    const record=frames.get(event.source),data=event.data;
    if(!record||event.origin!=='null'||!data||data.channel!=='wiki-interactive-v1')return;
    if(data.type==='resize'&&Number.isFinite(data.height))record.frame.style.height=Math.min(1600,Math.max(120,data.height))+'px';
    if(data.type==='ready'&&!record.failed){clearTimeout(record.timer);record.status.textContent='交互图已加载';}
    if(data.type==='error'){record.failed=true;clearTimeout(record.timer);record.status.textContent='交互图运行出错；正文和源码仍可阅读。';}
  });
  const observer='IntersectionObserver' in window?new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){observer.unobserve(entry.target);mount(entry.target);}
  },{rootMargin:'300px'}):null;
  function scan(){
    for(const [win,record] of frames)if(!record.frame.isConnected){clearTimeout(record.timer);frames.delete(win);}
    for(const block of document.querySelectorAll('.interactive-block:not([data-interactive-observed])')){
      block.dataset.interactiveObserved='true';if(observer)observer.observe(block);else mount(block);
    }
  }
  scan();new MutationObserver(scan).observe(document.body,{childList:true,subtree:true});

  /** 换主题：沙箱文档的颜色是灌进 srcdoc 的，只能重建一次 */
  addEventListener('wiki:theme',()=>{
    for(const block of document.querySelectorAll('.interactive-block[data-interactive-mounted]')){
      const host=block.querySelector('.interactive-host'),status=block.querySelector('.interactive-status');
      for(const [win,record] of frames){if(!record.frame.isConnected||host.contains(record.frame)){clearTimeout(record.timer);frames.delete(win);}}
      if(host)host.textContent='';
      if(status)status.textContent='交互图等待加载；也可展开源码阅读。';
      delete block.dataset.interactiveMounted;
      if(observer)observer.observe(block);else mount(block);
    }
  });
})();
