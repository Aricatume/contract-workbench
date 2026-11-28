import {withoutCredentials} from './storage.js';
export function buildExpertRequest(job,{name='',email='',note=''}={}){
 if(!job?.id||!Array.isArray(job.documents)||!Array.isArray(job.results))throw Error('Выберите сохранённую обработку.');
 for(const value of [name,email,note])if(typeof value!=='string'||value.length>4000)throw Error('Проверьте поля заявки.');
 return withoutCredentials({type:'expert-review-request-draft',sent:false,createdAt:new Date().toISOString(),contact:{name,email},note,job,documents:job.documents});
}
export function mountHandoff({container,getJob,isBusy=()=>false,onError=()=>{}}){
 const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
 const open=el('button','Подготовить заявку специалисту','button quiet');open.type='button';container.append(open);
 const dialog=el('dialog'),header=el('div',undefined,'dialog-heading');header.append(el('h2','Заявка специалисту'));
 const close=el('button','×','icon-button');close.setAttribute('aria-label','Закрыть заявку');close.type='button';close.addEventListener('click',()=>dialog.close());header.append(close);dialog.append(header);
 dialog.append(el('p','Скачайте заявку с выбранной обработкой и исходным договором. Файл можно передать выбранному специалисту самостоятельно. Приложение ничего не отправляет.','dialog-copy'));
 const form=el('form'),inputs={};
 for(const [key,label,type]of[['name','Ваше имя','text'],['email','Контактный email','email'],['note','Что нужно проверить','textarea']]){
  const wrap=el('div',undefined,'field'),caption=el('label',label),input=el(type==='textarea'?'textarea':'input');input.id='expert-'+key;caption.htmlFor=input.id;input.maxLength=4000;if(type!=='textarea')input.type=type;else input.rows=5;inputs[key]=input;wrap.append(caption,input);form.append(wrap);
 }
 const submit=el('button','Скачать заявку · JSON','button primary');submit.type='submit';form.append(submit);dialog.append(form);document.body.append(dialog);
 open.addEventListener('click',()=>{if(isBusy())return;if(!getJob()){onError('Выберите обработку для заявки.');return;}dialog.showModal();});
 form.addEventListener('submit',event=>{event.preventDefault();try{const draft=buildExpertRequest(getJob(),Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,input.value])));const url=URL.createObjectURL(new Blob([JSON.stringify(draft,null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download='expert-review-draft.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);dialog.close();}catch(error){onError(error.message);}});
 return {sync(){open.disabled=isBusy()||!getJob();}};
}
