// Shared stylesheet for the server-rendered pages that do not use the workspace layout.
export const BASE_STYLE = `<meta name="viewport" content="width=device-width, initial-scale=1"><style>
*{box-sizing:border-box}
body{margin:0;color:#172e44;background:#eef2f6;font:15px/1.55 "Segoe UI",system-ui,-apple-system,sans-serif}
body>header{background:linear-gradient(90deg,#003b6f,#005aa3);color:#fff;padding:.9rem 2rem;font-size:.9rem;box-shadow:0 2px 6px rgba(0,0,0,.15)}
body>header strong{font-size:1.15rem;margin-right:.5rem;letter-spacing:.2px}
body>header a{color:#fff}
main{max-width:76rem;margin:1.5rem auto;padding:1.5rem 2rem;background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(16,42,67,.12);min-height:70vh}
body>h1,body>h2,body>p,body>ul,body>form,body>table,body>section{max-width:76rem;margin-left:auto;margin-right:auto;padding-left:2rem;padding-right:2rem}
h1{font-size:1.7rem;margin:.2rem 0 1rem;color:#003b6f}
h2{font-size:1.2rem;margin:1.8rem 0 .6rem;padding-bottom:.3rem;border-bottom:2px solid #e1e8ef;color:#003b6f}
h3{font-size:1.05rem;color:#003b6f}
a{color:#005aa3;text-decoration:none}a:hover{text-decoration:underline}
p{margin:.5rem 0}
ul{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:.6rem}
li{background:#f7fafc;border:1px solid #d9e2ec;border-left:4px solid #005aa3;border-radius:6px;padding:.6rem .8rem;overflow-wrap:anywhere}
li a{font-weight:600}
table{width:100%;border-collapse:collapse;margin:1rem 0;font-size:.9rem}
th{background:#f0f4f8;text-align:left;font-weight:600;color:#334e68;padding:.6rem;border-bottom:2px solid #d9e2ec}
td{padding:.6rem;border-bottom:1px solid #e4ebf1;vertical-align:top;overflow-wrap:anywhere}
tr:hover td{background:#f9fbfd}
td form{display:inline-flex;flex-wrap:wrap;gap:.4rem;align-items:end;margin:.2rem .3rem .2rem 0;padding:0;border:0;background:none}
form{background:#f7fafc;border:1px solid #d9e2ec;border-radius:8px;padding:1rem 1.2rem;margin:1rem 0;display:grid;grid-template-columns:repeat(auto-fill,minmax(16rem,1fr));gap:.8rem 1.2rem;align-items:end}
form>button,form>input[type=hidden]+button{justify-self:start}
label{display:flex;flex-direction:column;font-weight:600;font-size:.85rem;color:#334e68;gap:.25rem}
input,select,textarea{font:inherit;font-weight:400;padding:.45rem .6rem;border:1px solid #bcccdc;border-radius:5px;background:#fff;color:#172e44;width:100%}
input:focus,select:focus,textarea:focus{outline:none;border-color:#005aa3;box-shadow:0 0 0 3px rgba(0,90,163,.2)}
button{font:inherit;font-weight:600;padding:.5rem 1rem;border-radius:5px;background:#005aa3;color:#fff;border:1px solid #005aa3;cursor:pointer;white-space:nowrap}
button:hover{background:#003b6f}
button[value=revoke],button[value=reject],button[value=disable]{background:#fff;color:#ba2525;border-color:#ba2525}
pre,code{background:#f0f4f8;border-radius:4px;padding:.1rem .3rem;font-size:.85rem}
pre{padding:.8rem;overflow:auto}
:focus-visible{outline:3px solid #ffb81c;outline-offset:2px}
</style>`;
