import React, { useState, useRef, useEffect } from 'react';
import { 
  Send, 
  Bot, 
  User, 
  Menu, 
  Plus, 
  MessageSquare, 
  Settings, 
  LogOut, 
  FileUp, 
  Table as TableIcon,
  ChevronRight,
  Download,
  Play,
  CheckCircle2,
  Loader2
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import * as XLSX from 'xlsx';
import { saveAs } from 'file-saver';
import { cn } from './lib/utils';

type AnalysisMode = 'single' | 'double' | 'general';

export default function App() {
  // App States
  const [data, setData] = useState<any[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [step, setStep] = useState<1 | 2 | 3>(1); // 1: Upload, 2: Config, 3: Processing
  
  // Config States
  const [mode, setMode] = useState<AnalysisMode>('single');
  const [selectedCol1, setSelectedCol1] = useState('');
  const [selectedCol2, setSelectedCol2] = useState('');
  const [relationshipContext, setRelationshipContext] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('Você é um motor de classificação de dados. Sua saída deve ser ESTRITAMENTE e APENAS uma das palavras ou categorias solicitadas pelo usuário. NUNCA forneça explicações, justificativas ou formatações Markdown (como negrito). Se o usuário pedir para classificar entre A, B ou C, responda apenas "A", "B" ou "C".');
  const [userPromptBase, setUserPromptBase] = useState('Avalie os textos abaixo e classifique estritamente como:\n- Número diferente\n- Bairro diferente\n- Rua diferente\n- igual\n\nConsidere variações de escrita (januária = JANUARIA). O bairro geralmente está após a última vírgula.');
  
  // Processing States
  const [results, setResults] = useState<any[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [currentProgress, setCurrentProgress] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Auto-scroll logs
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs]);

  // Handle File Upload
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const dataBuffer = evt.target?.result;
        const wb = XLSX.read(dataBuffer, { type: 'array' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        
        // Obter todas as linhas como arrays para garantir que nenhuma coluna seja ignorada
        const rawData = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" }) as any[][];
        if (rawData.length === 0) throw new Error("Planilha vazia");

        // Identificar cabeçalhos (primeira linha)
        const headerRow = rawData[0];
        const headers = headerRow.map((h, i) => {
          const val = String(h || "").trim();
          return val || `Coluna_${i + 1}`;
        });
        
        // Converter as linhas subsequentes em objetos
        const jsonData = rawData.slice(1).filter(row => row.some(cell => cell !== "")).map(row => {
          const obj: any = {};
          headers.forEach((header, index) => {
            obj[header] = row[index] !== undefined ? row[index] : "";
          });
          return obj;
        });
        
        if (jsonData.length > 0) {
          setData(jsonData);
          setColumns(headers);
          setStep(2);
          setLogs([`Arquivo "${file.name}" lido com sucesso. ${jsonData.length} linhas e ${headers.length} colunas encontradas.`]);
        } else {
          throw new Error("Nenhum dado encontrado após a linha de cabeçalho.");
        }
      } catch (err) {
        setLogs([`❌ Erro ao ler arquivo: ${err instanceof Error ? err.message : String(err)}`]);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Filtro de Dados
  const [filterCol, setFilterCol] = useState('');
  const [filterVal, setFilterVal] = useState('');
  const [filteredData, setFilteredData] = useState<any[]>([]);

  useEffect(() => {
    if (data.length > 0) {
      if (filterCol && filterVal) {
        setFilteredData(data.filter(row => String(row[filterCol] || '').includes(filterVal)));
      } else {
        setFilteredData(data);
      }
    }
  }, [data, filterCol, filterVal]);

  // Start Batch Process (The core Python logic)
  const startProcessing = async () => {
    setIsProcessing(true);
    setResults([]);
    setCurrentProgress(0);
    setLogs(['Iniciando processamento em lote...']);
    setStep(3);

    const dataToProcess = [...filteredData];
    const processedResults = [];

    try {
      if (mode === 'general') {
        const textToAnalyze = dataToProcess
          .map(row => String(row[selectedCol1] || ''))
          .filter(t => t.trim().length > 0)
          .join('\n');
        
        setLogs(prev => [...prev, `Analisando base completa (${textToAnalyze.length} caracteres)...`]);
        
        const response = await fetchGeminiResponse(systemPrompt, `${userPromptBase}\n\nCONTEÚDO:\n${textToAnalyze}`);
        setResults([{ id: 'Geral', analise: response }]);
        setLogs(prev => [...prev, '✓ Análise geral concluída.']);
      } else {
        const totalRows = dataToProcess.length;
        const configuredConcurrency = Number(import.meta.env.VITE_VERTEX_MAX_CONCURRENCY ?? 4);
        const concurrency = Number.isFinite(configuredConcurrency)
          ? Math.min(10, Math.max(1, Math.floor(configuredConcurrency)))
          : 4;
        const visibleResults: any[] = new Array(totalRows);
        const uiUpdateEvery = 10;
        let nextIndex = 0;
        let completed = 0;

        setLogs(prev => [
          ...prev,
          `Processamento paralelo iniciado (${Math.min(concurrency, totalRows)} workers para ${totalRows} linhas).`,
        ]);

        const worker = async () => {
          while (true) {
            const i = nextIndex++;
            if (i >= totalRows) break;

            const row = dataToProcess[i];
            let textToClassify = '';

            if (mode === 'single') {
              textToClassify = String(row[selectedCol1] || '');
            } else {
              textToClassify = `Texto 1: ${row[selectedCol1]}\nTexto 2: ${row[selectedCol2]}\nRelação: ${relationshipContext}`;
            }

            if (!textToClassify.trim()) {
              visibleResults[i] = { ...row, categoria_ia: '' };
              completed++;
            } else {
              try {
                const result = await fetchGeminiResponse(systemPrompt, `${userPromptBase}\n\nENTRADA:\n${textToClassify}`);
                visibleResults[i] = { ...row, categoria_ia: result };
              } catch (rowError: any) {
                visibleResults[i] = { ...row, categoria_ia: `ERRO: ${rowError?.message ?? 'Falha desconhecida'}` };
              } finally {
                completed++;
              }
            }

            if (completed % uiUpdateEvery === 0 || completed === totalRows) {
              const compactResults = visibleResults.filter(Boolean);
              setResults([...compactResults]);
              setCurrentProgress(Math.round((completed / totalRows) * 100));
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(concurrency, totalRows) }, () => worker())
        );

        processedResults.push(...visibleResults.filter(Boolean));
        setResults([...processedResults]);
        setCurrentProgress(100);
        setLogs(prev => [...prev, '✓ Processamento de todas as linhas concluído!']);
      }
    } catch (err) {
      setLogs(prev => [...prev, `❌ Erro no processamento: ${err instanceof Error ? err.message : String(err)}`]);
    } finally {
      setIsProcessing(false);
    }
  };

  const fetchGeminiResponse = async (system: string, user: string, retryCount = 0): Promise<string> => {
    try {
      const { getVertexAccessToken, callVertexGemini } = await import('./services/vertexService');
      const token = await getVertexAccessToken();
      let result = await callVertexGemini(system, user, token);

      // Limpeza básica do resultado
      result = result.replace(/^(Classificação|Categoria|Resultado|Análise):\s*/i, "");
      result = result.replace(/[*.#]/g, "").trim();
      return result.split("\n")[0].trim();
    } catch (error: any) {
      const isQuotaError = error?.status === 429 || error?.message?.includes('429') || error?.message?.includes('EXHAUSTED');
      
      if (isQuotaError && retryCount < 3) {
        const waitTime = (retryCount + 1) * 5000;
        setLogs(prev => [...prev, `⏳ Limite atingido. Aguardando ${waitTime/1000}s para tentar novamente...`]);
        await new Promise(r => setTimeout(r, waitTime));
        return fetchGeminiResponse(system, user, retryCount + 1);
      }
      
      console.error("Erro na API:", error);
      throw error;
    }
  };

  const downloadResults = () => {
    const ws = XLSX.utils.json_to_sheet(step === 3 && results.length > 0 ? results : data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Resultados");
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    saveAs(new Blob([wbout], { type: "application/octet-stream" }), "resultados_crias_ai.xlsx");
  };

  return (
    <div className="flex h-screen w-full bg-[#f8fafc] text-slate-900 font-sans overflow-hidden">
      <motion.aside 
        initial={false}
        animate={{ width: isSidebarOpen ? 260 : 0 }}
        className={cn(
          "bg-[#0f172a] text-slate-200 flex flex-col h-full shrink-0 border-r border-slate-800 transition-all duration-300 ease-in-out overflow-hidden relative"
        )}
      >
        <div className="p-4 flex flex-col h-full min-w-[260px]">
          <div className="flex items-center gap-2 mb-8 px-2">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center">
              <Bot size={20} className="text-white" />
            </div>
            <span className="font-bold text-xl tracking-tight text-white focus:outline-none">Crias.ai</span>
          </div>

          <div className="space-y-4">
             <div className="px-2">
                <p className="text-[10px] uppercase tracking-wider text-slate-500 font-bold mb-3">Status do Projeto</p>
                <div className="space-y-3">
                  <div className="flex items-center gap-3 text-sm text-slate-400">
                    <div className={cn("w-2 h-2 rounded-full", step >= 1 ? "bg-green-500" : "bg-slate-700")} />
                    Upload de Dados
                  </div>
                  <div className="flex items-center gap-3 text-sm text-slate-400">
                    <div className={cn("w-2 h-2 rounded-full", step >= 2 ? "bg-green-500" : "bg-slate-700")} />
                    Configuração de IA
                  </div>
                  <div className="flex items-center gap-3 text-sm text-slate-400">
                    <div className={cn("w-2 h-2 rounded-full", step >= 3 ? "bg-green-500" : "bg-slate-700")} />
                    Resultados
                  </div>
                </div>
             </div>
          </div>

          <div className="mt-auto border-t border-slate-800 pt-4 px-2">
             <p className="text-[10px] text-slate-500 mb-2">Conectado como Administrador</p>
             <div className="flex items-center gap-3 py-2">
                <div className="w-8 h-8 rounded-full bg-slate-700 flex items-center justify-center text-xs font-bold">DF</div>
                <div className="text-xs">
                   <p className="font-medium text-slate-200 truncate w-32">Dérik Fernandes</p>
                   <p className="text-slate-500">CTO @ Crias</p>
                </div>
             </div>
          </div>
        </div>
      </motion.aside>

      <main className="flex-1 flex flex-col h-full bg-white relative overflow-hidden">
        <header className="h-16 border-b border-slate-100 flex items-center justify-between px-6 bg-white/80 backdrop-blur-md z-10 sticky top-0">
          <div className="flex items-center gap-4">
            <button 
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              className="p-2 hover:bg-slate-50 rounded-lg transition-colors text-slate-500"
            >
              <Menu size={20} />
            </button>
            <h1 className="font-semibold text-slate-700">Conversor de Protótipo Colab</h1>
          </div>
          
          <div className="flex items-center gap-3">
             {data.length > 0 && (
               <button 
                onClick={() => { setData([]); setStep(1); setResults([]); }}
                className="text-xs font-medium text-slate-400 hover:text-slate-600 px-3 py-1.5 rounded-lg hover:bg-slate-50 transition-colors"
               >
                 Limpar Projeto
               </button>
             )}
             <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-500">
                <User size={18} />
             </div>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-6 md:p-8">
           <div className="max-w-5xl mx-auto space-y-8">
              {step === 1 && (
                <motion.div 
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex flex-col items-center justify-center min-h-[500px] border-2 border-dashed border-slate-200 rounded-3xl bg-slate-50/50 p-12 text-center"
                >
                  <div className="w-20 h-20 rounded-full bg-blue-50 flex items-center justify-center text-blue-600 mb-6">
                    <FileUp size={40} />
                  </div>
                  <h2 className="text-2xl font-bold text-slate-900 mb-2">Importe sua Base de Dados</h2>
                  <p className="text-slate-500 max-w-md mb-8">
                    Selecione o arquivo .xlsx ou .csv que você estava usando no seu Colab para iniciar a categorização automática.
                  </p>
                  <input 
                    type="file" 
                    ref={fileInputRef} 
                    onChange={handleFileUpload} 
                    className="hidden" 
                    accept=".xlsx,.xls,.csv" 
                  />
                  <button 
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-2 bg-blue-600 text-white px-8 py-4 rounded-2xl font-bold shadow-lg shadow-blue-500/20 hover:bg-blue-700 active:scale-95 transition-all"
                  >
                    Selecionar Planilha
                    <ChevronRight size={18} />
                  </button>
                </motion.div>
              )}

              {step === 2 && (
                <motion.div 
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="space-y-8"
                >
                   <div className="flex items-start justify-between">
                      <div>
                        <h2 className="text-2xl font-bold text-slate-900">Configurar Análise</h2>
                        <p className="text-slate-500">Defina como a IA deve processar as {data.length} linhas importadas.</p>
                      </div>
                      <div className="flex gap-2">
                         <div className="bg-slate-100 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 flex items-center gap-2">
                            <TableIcon size={14} />
                            {data.length} Históricos
                         </div>
                      </div>
                   </div>

                   <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                      <div className="lg:col-span-1 space-y-6">
                         <div className="space-y-4">
                            <p className="text-sm font-bold text-slate-700 px-1">Modo de Operação</p>
                            {[
                                { id: 'single', label: 'Coluna Única', desc: 'Processa linha por linha baseado em uma coluna.' },
                                { id: 'double', label: 'Colunas Combinadas', desc: 'Cruza informações de duas colunas.' },
                                { id: 'general', label: 'Análise Geral', desc: 'Analisa toda a coluna de uma vez.' },
                            ].map((m) => (
                              <button 
                                key={m.id}
                                onClick={() => setMode(m.id as AnalysisMode)}
                                className={cn(
                                  "w-full text-left p-4 rounded-2xl border-2 transition-all",
                                  mode === m.id 
                                    ? "border-blue-500 bg-blue-50/50" 
                                    : "border-slate-100 hover:border-slate-200 bg-white"
                                )}
                              >
                                <div className="flex items-center justify-between mb-1">
                                    <span className={cn("font-bold", mode === m.id ? "text-blue-700" : "text-slate-700")}>{m.label}</span>
                                    {mode === m.id && <CheckCircle2 size={16} className="text-blue-500" />}
                                </div>
                                <p className="text-xs text-slate-500 leading-relaxed">{m.desc}</p>
                              </button>
                            ))}
                         </div>

                         <div className="space-y-4 pt-4 border-t border-slate-100">
                            <p className="text-sm font-bold text-slate-700 px-1">Filtro de Dados (Opcional)</p>
                            <div className="space-y-3 p-4 bg-slate-50 rounded-2xl border border-slate-100">
                               <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Coluna para Filtrar</label>
                                  <select 
                                    value={filterCol} 
                                    onChange={(e) => setFilterCol(e.target.value)}
                                    className="w-full text-xs p-2 rounded-lg border border-slate-200 bg-white"
                                  >
                                     <option value="">Nenhum...</option>
                                     {columns.map(c => <option key={c} value={c}>{c}</option>)}
                                  </select>
                               </div>
                               <div className="space-y-1">
                                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Valor do Filtro</label>
                                  <input 
                                    type="text" 
                                    value={filterVal}
                                    onChange={(e) => setFilterVal(e.target.value)}
                                    placeholder="Ex: i-Cidade"
                                    className="w-full text-xs p-2 rounded-lg border border-slate-200 bg-white"
                                  />
                               </div>
                               <p className="text-[10px] text-slate-500 italic">
                                  {filteredData.length} de {data.length} registros selecionados.
                               </p>
                            </div>
                         </div>
                      </div>

                      <div className="lg:col-span-2 space-y-6">
                         <div className="bg-slate-50/50 p-6 rounded-3xl border border-slate-100 space-y-6">
                            <div className="grid grid-cols-2 gap-4">
                               <div className="space-y-2">
                                  <label className="text-xs font-bold text-slate-500 uppercase px-1">Coluna Principal</label>
                                  <select 
                                    value={selectedCol1} 
                                    onChange={(e) => setSelectedCol1(e.target.value)}
                                    className="w-full p-3 rounded-xl border border-slate-200 bg-white focus:border-blue-500 outline-none transition-all shadow-sm"
                                  >
                                      <option value="">Selecione...</option>
                                      {columns.map(c => <option key={c} value={c}>{c}</option>)}
                                  </select>
                               </div>
                               {mode === 'double' && (
                                 <div className="space-y-2">
                                   <label className="text-xs font-bold text-slate-500 uppercase px-1">Segunda Coluna</label>
                                   <select 
                                     value={selectedCol2} 
                                     onChange={(e) => setSelectedCol2(e.target.value)}
                                     className="w-full p-3 rounded-xl border border-slate-200 bg-white focus:border-blue-500 outline-none transition-all shadow-sm"
                                   >
                                       <option value="">Selecione...</option>
                                       {columns.map(c => <option key={c} value={c}>{c}</option>)}
                                   </select>
                                 </div>
                               )}
                            </div>

                            {mode === 'double' && (
                              <div className="space-y-2">
                                 <label className="text-xs font-bold text-slate-500 uppercase px-1">Explicação da Relação</label>
                                 <input 
                                   type="text"
                                   value={relationshipContext}
                                   onChange={(e) => setRelationshipContext(e.target.value)}
                                   placeholder="Ex: A Coluna 1 é a pergunta e a Coluna 2 é a resposta dada"
                                   className="w-full p-3 rounded-xl border border-slate-200 bg-white focus:border-blue-500 outline-none transition-all shadow-sm"
                                 />
                              </div>
                            )}

                            <div className="space-y-2">
                               <label className="text-xs font-bold text-slate-500 uppercase px-1">Instrução do Sistema (Quem é a IA?)</label>
                               <textarea 
                                 value={systemPrompt}
                                 onChange={(e) => setSystemPrompt(e.target.value)}
                                 className="w-full p-3 rounded-xl border border-slate-200 bg-white focus:border-blue-500 outline-none transition-all shadow-sm min-h-[80px]"
                               />
                            </div>

                            <div className="space-y-2">
                               <label className="text-xs font-bold text-slate-500 uppercase px-1">Prompt de Comando (O que processar?)</label>
                               <textarea 
                                 value={userPromptBase}
                                 onChange={(e) => setUserPromptBase(e.target.value)}
                                 className="w-full p-3 rounded-xl border border-slate-200 bg-white focus:border-blue-500 outline-none transition-all shadow-sm min-h-[80px]"
                               />
                            </div>

                            <div className="pt-4">
                               <button 
                                 disabled={!selectedCol1 || (mode === 'double' && !selectedCol2) || filteredData.length === 0}
                                 onClick={startProcessing}
                                 className="w-full flex items-center justify-center gap-3 bg-blue-600 text-white py-4 rounded-2xl font-bold shadow-lg shadow-blue-500/20 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed active:scale-95 transition-all"
                               >
                                 <Play size={18} />
                                 Processar {filteredData.length} registros
                               </button>
                            </div>
                         </div>
                      </div>
                   </div>

                   {/* Data Preview Section */}
                   <div className="border border-slate-100 rounded-3xl overflow-hidden shadow-sm">
                      <div className="bg-slate-50 px-6 py-3 border-b border-slate-100 flex items-center justify-between">
                         <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Prévia dos Dados Selecionados</span>
                         <span className="text-[10px] font-bold text-blue-500 uppercase tracking-widest">{filteredData.length} Linhas</span>
                      </div>
                      <div className="overflow-x-auto">
                         <table className="w-full text-xs text-left">
                            <thead className="bg-white border-b border-slate-100">
                               <tr>
                                  {columns.slice(0, 8).map(c => (
                                    <th key={c} className="p-3 font-bold text-slate-700">{c}</th>
                                  ))}
                                  {columns.length > 8 && <th className="p-3 text-slate-400">...</th>}
                               </tr>
                            </thead>
                            <tbody>
                               {filteredData.slice(0, 5).map((row, i) => (
                                 <tr key={i} className="hover:bg-slate-50/50 transition-colors">
                                    {columns.slice(0, 8).map(c => (
                                      <td key={c} className="p-3 text-slate-500 border-r border-slate-50 last:border-none truncate max-w-[150px]">{String(row[c] || '')}</td>
                                    ))}
                                    {columns.length > 8 && <td className="p-3 italic text-slate-300">mult. colunas</td>}
                                 </tr>
                               ))}
                            </tbody>
                         </table>
                      </div>
                   </div>
                </motion.div>
              )}

              {step === 3 && (
                <motion.div 
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="space-y-6"
                >
                   <div className="flex items-center justify-between">
                      <div>
                        <h2 className="text-2xl font-bold text-slate-900">Processamento em Tempo Real</h2>
                        <p className="text-slate-500">Acompanhe a IA analisando cada registro da sua base.</p>
                      </div>
                      {!isProcessing && (
                        <button 
                          onClick={downloadResults}
                          className="flex items-center gap-2 bg-green-600 text-white px-6 py-3 rounded-xl font-bold shadow-lg shadow-green-500/10 hover:bg-green-700 transition-all"
                        >
                          <Download size={18} />
                          Baixar Planilha Atualizada
                        </button>
                      )}
                   </div>

                   <div className="bg-slate-100 h-4 rounded-full overflow-hidden border border-slate-200 shadow-inner">
                      <motion.div 
                        initial={{ width: 0 }}
                        animate={{ width: `${currentProgress}%` }}
                        className="bg-blue-500 h-full relative"
                      >
                         <div className="absolute inset-0 bg-gradient-to-r from-white/20 to-transparent animate-shimmer" style={{ backgroundSize: '1000px 100%' }}></div>
                      </motion.div>
                   </div>
                   <div className="flex justify-between text-xs font-bold text-slate-400 uppercase tracking-widest">
                      <span>{currentProgress}% Concluído</span>
                      <span>{results.length} de {filteredData.length} registros</span>
                   </div>

                   <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 h-[500px]">
                      <div className="bg-[#0f172a] rounded-3xl p-6 flex flex-col h-full border border-slate-800 shadow-2xl">
                         <div className="flex items-center gap-2 mb-4 text-slate-400">
                            <Loader2 size={16} className={isProcessing ? "animate-spin" : ""} />
                            <span className="text-[10px] font-bold uppercase tracking-widest">Console do Servidor</span>
                         </div>
                         <div 
                          ref={scrollRef}
                          className="flex-1 overflow-y-auto space-y-2 font-mono text-[13px] text-blue-400 no-scrollbar"
                         >
                            {logs.map((log, i) => (
                              <div key={i} className="flex gap-2">
                                <span className="text-slate-600">[{new Date().toLocaleTimeString()}]</span>
                                <span>{log}</span>
                              </div>
                            ))}
                         </div>
                      </div>

                      <div className="bg-white rounded-3xl border border-slate-200 flex flex-col h-full overflow-hidden shadow-sm">
                         <div className="p-4 border-b border-slate-100 flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-500 uppercase tracking-widest">Preview dos Resultados</span>
                         </div>
                         <div className="flex-1 overflow-auto p-4 no-scrollbar">
                            <table className="w-full text-sm">
                               <thead className="bg-slate-50 sticky top-0">
                                  <tr>
                                     <th className="p-3 text-left border-b border-slate-100">ID</th>
                                     <th className="p-3 text-left border-b border-slate-100">Original ({selectedCol1})</th>
                                     <th className="p-3 text-left border-b border-slate-100 bg-blue-50 text-blue-700">Resultado IA</th>
                                  </tr>
                               </thead>
                               <tbody className="divide-y divide-slate-100">
                                  {results.length === 0 ? (
                                    <tr>
                                       <td colSpan={3} className="p-12 text-center text-slate-400 italic">Aguardando dados...</td>
                                    </tr>
                                  ) : (
                                    results.map((row, i) => (
                                      <tr key={i} className="hover:bg-slate-50 transition-colors">
                                         <td className="p-3 text-slate-400 text-xs">#{i + 1}</td>
                                         <td className="p-3 text-slate-600 truncate max-w-[150px]">{String(row[selectedCol1] || '')}</td>
                                         <td className="p-3 font-medium text-blue-600">
                                            {row.categoria_ia || row.analise || "—"}
                                         </td>
                                      </tr>
                                    ))
                                  )}
                               </tbody>
                            </table>
                         </div>
                      </div>
                   </div>
                </motion.div>
              )}
           </div>
        </div>
      </main>
    </div>
  );
}

