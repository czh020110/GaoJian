const form=document.querySelector('#login-form'),button=document.querySelector('#submit'),error=document.querySelector('#error'),toggle=document.querySelector('#auth-toggle'),title=document.querySelector('#auth-title'),hint=document.querySelector('#auth-hint');
let registering=false;
const fragment=new URLSearchParams(location.hash.slice(1)),incoming=fragment.get('invite');
if(incoming&&/^gi_[A-Za-z0-9_-]{43}$/.test(incoming)){sessionStorage.setItem('gaojian-invite',incoming);history.replaceState(null,'',location.pathname+location.search);}
const invite=()=>sessionStorage.getItem('gaojian-invite');
try{form.username.value=localStorage.getItem('pm-username')||'';}catch{}
if(invite())hint.textContent='登录或注册后加入共享工作区';
function showError(message){error.textContent=message;error.hidden=false;}
async function enter(){
 const token=invite();
 if(token){const response=await fetch('/api/shares/accept',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});const value=await response.json();if(!response.ok)throw new Error(value.error||'无法加入工作区');sessionStorage.removeItem('gaojian-invite');location.assign('/?workspace='+encodeURIComponent(value.workspaceId));return;}
 const next=new URLSearchParams(location.search).get('next');location.assign(next&&next.startsWith('/')&&!next.startsWith('//')&&!next.startsWith('/login')?next:'/');
}
toggle.addEventListener('click',()=>{registering=!registering;title.textContent=registering?'注册':'登录';toggle.textContent=registering?'已有账号？登录':'没有账号？注册';button.textContent=registering?'创建账号':'进入工作台';form.password.autocomplete=registering?'new-password':'current-password';form.password.minLength=registering?8:0;error.hidden=true;});
form.addEventListener('submit',async event=>{
 event.preventDefault();error.hidden=true;button.disabled=true;button.textContent=registering?'正在注册…':'正在登录…';
 try{const username=form.username.value.trim();const response=await fetch(registering?'/api/auth/register':'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:form.password.value})});const value=await response.json();if(!response.ok)throw new Error(value.error||'登录失败');try{localStorage.setItem('pm-username',username);}catch{}await enter();}
 catch(cause){showError(cause.message||'暂时无法连接服务器');button.disabled=false;button.textContent=registering?'创建账号':'进入工作台';}
});
if(location.pathname==='/join'&&invite())fetch('/api/auth/session',{cache:'no-store'}).then(response=>{if(response.ok){button.disabled=true;return enter().catch(cause=>{showError(cause.message);button.disabled=false;});}}).catch(()=>{});
