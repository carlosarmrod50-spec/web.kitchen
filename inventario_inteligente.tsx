import React, { useState, useEffect, useRef } from 'react';
import { 
  Home, 
  ShoppingCart, 
  Camera, 
  Plus, 
  Minus, 
  Trash2, 
  Check, 
  Loader2, 
  AlertCircle 
} from 'lucide-react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, onAuthStateChanged, signInWithCustomToken } from 'firebase/auth';
import { 
  getFirestore, 
  collection, 
  onSnapshot, 
  doc, 
  setDoc, 
  deleteDoc, 
  updateDoc 
} from 'firebase/firestore';

// --- Configuración de Firebase ---
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {};
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const appId = typeof __app_id !== 'undefined' ? __app_id : 'inventario-familia-app';

// --- Configuración de Gemini API ---
const apiKey = ""; // Provisto por el entorno en tiempo de ejecución

export default function App() {
  const [user, setUser] = useState(null);
  const [inventory, setInventory] = useState([]);
  const [activeTab, setActiveTab] = useState('inventory'); // 'inventory', 'shopping', 'scan'
  
  // Estados UI
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newItem, setNewItem] = useState({ name: '', quantity: 1, threshold: 1 });
  const [scanState, setScanState] = useState('idle'); // 'idle', 'scanning', 'success', 'error'
  const [scanErrorMsg, setScanErrorMsg] = useState('');
  
  const fileInputRef = useRef(null);

  // --- 1. Autenticación ---
  useEffect(() => {
    const initAuth = async () => {
      try {
        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
          await signInWithCustomToken(auth, __initial_auth_token);
        } else {
          await signInAnonymously(auth);
        }
      } catch (error) {
        console.error("Error en autenticación:", error);
      }
    };
    initAuth();

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      if (!currentUser) setLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // --- 2. Cargar Datos de Firestore ---
  useEffect(() => {
    if (!user) return;

    const inventoryRef = collection(db, 'artifacts', appId, 'users', user.uid, 'inventory');
    
    const unsubscribe = onSnapshot(inventoryRef, (snapshot) => {
      const items = [];
      snapshot.forEach((doc) => {
        items.push({ id: doc.id, ...doc.data() });
      });
      // Ordenar alfabéticamente en memoria
      items.sort((a, b) => a.name.localeCompare(b.name));
      setInventory(items);
      setLoading(false);
    }, (error) => {
      console.error("Error cargando inventario:", error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [user]);

  // --- 3. Operaciones del Inventario ---
  const handleAddItem = async (e) => {
    e.preventDefault();
    if (!user || !newItem.name.trim()) return;

    try {
      const itemRef = doc(collection(db, 'artifacts', appId, 'users', user.uid, 'inventory'));
      await setDoc(itemRef, {
        name: newItem.name.trim(),
        quantity: Number(newItem.quantity),
        threshold: Number(newItem.threshold),
        updatedAt: new Date().toISOString()
      });
      setNewItem({ name: '', quantity: 1, threshold: 1 });
      setShowAddModal(false);
    } catch (error) {
      console.error("Error al agregar:", error);
    }
  };

  const updateQuantity = async (id, currentQty, change) => {
    if (!user) return;
    const newQty = Math.max(0, currentQty + change);
    try {
      const itemRef = doc(db, 'artifacts', appId, 'users', user.uid, 'inventory', id);
      await updateDoc(itemRef, { 
        quantity: newQty,
        updatedAt: new Date().toISOString()
      });
    } catch (error) {
      console.error("Error al actualizar:", error);
    }
  };

  const deleteItem = async (id) => {
    if (!user) return;
    if (window.confirm("¿Seguro que quieres eliminar este artículo?")) {
      try {
        const itemRef = doc(db, 'artifacts', appId, 'users', user.uid, 'inventory', id);
        await deleteDoc(itemRef);
      } catch (error) {
        console.error("Error al eliminar:", error);
      }
    }
  };

  const markAsBought = async (id, threshold) => {
    // Al comprar, rellenamos la cantidad al menos hasta el umbral sugerido
    if (!user) return;
    try {
      const itemRef = doc(db, 'artifacts', appId, 'users', user.uid, 'inventory', id);
      await updateDoc(itemRef, { 
        quantity: Math.max(threshold, 1), 
        updatedAt: new Date().toISOString()
      });
    } catch (error) {
      console.error("Error al marcar comprado:", error);
    }
  };

  // --- 4. Escáner de Tickets con Inteligencia Artificial (Gemini) ---
  const handleImageCapture = async (e) => {
    const file = e.target.files[0];
    if (!file || !user) return;

    setScanState('scanning');
    
    try {
      // Convertir imagen a Base64
      const reader = new FileReader();
      reader.onloadend = async () => {
        const base64String = reader.result;
        const base64Data = base64String.split(',')[1];

        // Llamada a la API de Gemini
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-09-2025:generateContent?key=${apiKey}`;
        
        const payload = {
          contents: [{
            role: "user",
            parts: [
              { text: "Analiza esta imagen (puede ser un ticket de compra del supermercado o una foto de productos de despensa). Extrae los productos y sus cantidades. Devuelve un nombre genérico claro (ej. 'Leche', 'Huevos', 'Manzanas'). Si no detectas cantidad, asume 1." },
              { inlineData: { mimeType: file.type, data: base64Data } }
            ]
          }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                items: {
                  type: "ARRAY",
                  items: {
                    type: "OBJECT",
                    properties: {
                      name: { type: "STRING", description: "Nombre claro del producto" },
                      quantity: { type: "NUMBER", description: "Cantidad detectada" }
                    },
                    required: ["name", "quantity"]
                  }
                }
              },
              required: ["items"]
            }
          }
        };

        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });

          if (!response.ok) throw new Error("Error en la API de visión");
          
          const data = await response.json();
          const responseText = data.candidates?.[0]?.content?.parts?.[0]?.text;
          
          if (responseText) {
            const resultJSON = JSON.parse(responseText);
            const foundItems = resultJSON.items || [];
            
            if (foundItems.length === 0) {
              setScanState('error');
              setScanErrorMsg("No se detectaron productos claros en la imagen.");
              return;
            }

            // Procesar los items detectados e integrarlos al inventario
            for (const item of foundItems) {
              // Buscar si el item ya existe (búsqueda simple por nombre, ignorando mayúsculas)
              const existingItem = inventory.find(i => 
                i.name.toLowerCase() === item.name.toLowerCase()
              );

              if (existingItem) {
                // Actualizar cantidad sumando lo escaneado
                const itemRef = doc(db, 'artifacts', appId, 'users', user.uid, 'inventory', existingItem.id);
                await updateDoc(itemRef, { 
                  quantity: existingItem.quantity + item.quantity,
                  updatedAt: new Date().toISOString()
                });
              } else {
                // Crear nuevo producto
                const itemRef = doc(collection(db, 'artifacts', appId, 'users', user.uid, 'inventory'));
                await setDoc(itemRef, {
                  name: item.name,
                  quantity: item.quantity,
                  threshold: 1, // Por defecto 1 como mínimo sugerido
                  updatedAt: new Date().toISOString()
                });
              }
            }
            
            setScanState('success');
            setTimeout(() => {
              setScanState('idle');
              setActiveTab('inventory');
            }, 2500);

          } else {
            throw new Error("Respuesta vacía de la IA");
          }
        } catch (apiError) {
          console.error("Error de API:", apiError);
          setScanState('error');
          setScanErrorMsg("Hubo un problema al procesar la imagen. Intenta de nuevo.");
        }
      };
      reader.readAsDataURL(file);
    } catch (error) {
      console.error("Error general de escaneo:", error);
      setScanState('error');
      setScanErrorMsg("Error al leer la imagen.");
    }
  };

  // --- Renderizadores de Vistas ---
  const renderInventory = () => (
    <div className="animate-in fade-in duration-300">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 mb-6 md:mb-8">
        <div>
          <h2 className="text-2xl md:text-3xl font-bold text-gray-800">Mi Despensa</h2>
          <p className="text-gray-500 text-sm hidden md:block mt-1">Gestiona los productos de tu hogar.</p>
        </div>
        <button 
          onClick={() => setShowAddModal(true)}
          className="bg-emerald-500 text-white px-4 py-3 md:px-6 md:py-3 rounded-xl shadow-lg hover:bg-emerald-600 transition flex items-center justify-center gap-2"
        >
          <Plus size={20} />
          <span className="font-bold">Agregar Producto</span>
        </button>
      </div>

      {inventory.length === 0 ? (
        <div className="text-center text-gray-500 mt-10 md:mt-20 bg-white p-8 md:p-12 rounded-3xl border border-gray-100 shadow-sm max-w-lg mx-auto">
          <p className="text-lg md:text-xl font-medium text-gray-700">Tu inventario está vacío.</p>
          <p className="text-sm mt-2 mb-6">Agrega productos manualmente o usa el escáner de IA para leer un ticket.</p>
          <button 
            onClick={() => setShowAddModal(true)}
            className="bg-emerald-100 text-emerald-700 px-6 py-3 rounded-xl font-bold hover:bg-emerald-200 transition w-full sm:w-auto"
          >
            Agregar mi primer producto
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 md:gap-6">
          {inventory.map((item) => (
            <div key={item.id} className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 flex flex-col justify-between hover:shadow-md transition">
              <div className="flex justify-between items-start mb-4">
                <div>
                  <h3 className="font-bold text-gray-800 text-lg line-clamp-1">{item.name}</h3>
                  <p className="text-xs text-gray-400 mt-1">Min. sugerido: {item.threshold}</p>
                </div>
                {item.quantity <= item.threshold && item.quantity > 0 && (
                  <span className="bg-orange-100 text-orange-700 px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider">Por acabarse</span>
                )}
                {item.quantity === 0 && (
                  <span className="bg-red-100 text-red-700 px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider">Agotado</span>
                )}
              </div>
              
              <div className="flex items-center justify-between mt-4 pt-4 border-t border-gray-50">
                <button 
                  onClick={() => deleteItem(item.id)}
                  className="text-gray-300 hover:text-red-500 transition p-2 rounded-lg hover:bg-red-50"
                  title="Eliminar producto"
                >
                  <Trash2 size={18} />
                </button>
                <div className="flex items-center gap-3">
                  <button 
                    onClick={() => updateQuantity(item.id, item.quantity, -1)}
                    className="bg-gray-50 p-2 rounded-lg text-gray-600 hover:bg-red-100 hover:text-red-600 transition active:scale-95 border border-gray-200"
                  >
                    <Minus size={18} />
                  </button>
                  <span className="w-8 text-center font-bold text-2xl text-gray-800">{item.quantity}</span>
                  <button 
                    onClick={() => updateQuantity(item.id, item.quantity, 1)}
                    className="bg-gray-50 p-2 rounded-lg text-gray-600 hover:bg-emerald-100 hover:text-emerald-600 transition active:scale-95 border border-gray-200"
                  >
                    <Plus size={18} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderShoppingList = () => {
    // Filtrar los que están por debajo o igual a su umbral (y necesitamos comprar)
    const shoppingList = inventory.filter(item => item.quantity < item.threshold);

    return (
      <div className="animate-in fade-in duration-300">
        <h2 className="text-2xl md:text-3xl font-bold text-gray-800 mb-2">Lista del Súper</h2>
        <p className="text-gray-500 text-sm mb-6 md:mb-8">Se genera automáticamente según tu inventario.</p>

        {shoppingList.length === 0 ? (
          <div className="text-center text-gray-500 mt-10 bg-emerald-50 p-8 md:p-12 rounded-3xl border border-emerald-100 max-w-lg mx-auto">
            <Check size={64} className="mx-auto text-emerald-400 mb-4" />
            <p className="text-xl font-bold text-emerald-800">¡Todo listo!</p>
            <p className="mt-2 text-emerald-600">No te hace falta nada por el momento.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
            {shoppingList.map((item) => (
              <div key={item.id} className="bg-white p-5 rounded-2xl shadow-sm border border-gray-100 flex items-center justify-between">
                <div>
                  <h3 className="font-bold text-gray-800 text-lg">{item.name}</h3>
                  <p className="text-sm text-red-500 font-medium mt-1">
                    Tienes: {item.quantity} <span className="text-gray-400 font-normal">| Faltan {item.threshold - item.quantity}</span>
                  </p>
                </div>
                <button 
                  onClick={() => markAsBought(item.id, item.threshold)}
                  className="flex items-center gap-2 bg-emerald-100 text-emerald-700 px-4 py-2.5 rounded-xl text-sm font-bold hover:bg-emerald-200 transition"
                >
                  <Check size={18} /> Lo compré
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderScanner = () => (
    <div className="flex flex-col items-center justify-center min-h-[70vh] animate-in fade-in duration-300">
      
      {scanState === 'idle' && (
        <div className="text-center max-w-md bg-white p-8 md:p-12 rounded-3xl shadow-sm border border-gray-100">
          <div className="bg-emerald-100 p-6 rounded-full inline-block mb-6">
            <Camera size={48} className="text-emerald-600" />
          </div>
          <h2 className="text-2xl font-bold text-gray-800 mb-3">Escáner Inteligente</h2>
          <p className="text-gray-500 mb-8 text-sm md:text-base">
            Sube una foto de tu ticket de compra o de tu alacena. La IA identificará los productos y actualizará tu inventario automáticamente.
          </p>
          
          <input 
            type="file" 
            accept="image/*" 
            capture="environment"
            ref={fileInputRef}
            onChange={handleImageCapture}
            className="hidden"
          />
          <button 
            onClick={() => fileInputRef.current?.click()}
            className="w-full bg-emerald-500 text-white py-4 rounded-xl font-bold text-lg shadow-lg hover:bg-emerald-600 transition active:scale-95 flex items-center justify-center gap-3"
          >
            <Camera size={24} /> Tomar Foto o Subir Archivo
          </button>
        </div>
      )}

      {scanState === 'scanning' && (
        <div className="text-center flex flex-col items-center bg-white p-12 rounded-3xl shadow-sm border border-gray-100 max-w-md w-full">
          <Loader2 size={48} className="text-emerald-500 animate-spin mb-6" />
          <h2 className="text-xl font-bold text-gray-800">Analizando Imagen...</h2>
          <p className="text-gray-500 mt-2">La IA está leyendo los productos, esto tomará unos segundos.</p>
        </div>
      )}

      {scanState === 'success' && (
        <div className="text-center flex flex-col items-center bg-white p-12 rounded-3xl shadow-sm border border-gray-100 max-w-md w-full">
          <div className="bg-green-100 p-5 rounded-full mb-6">
            <Check size={48} className="text-green-500" />
          </div>
          <h2 className="text-2xl font-bold text-green-700">¡Inventario Actualizado!</h2>
          <p className="text-gray-500 mt-2">Se han agregado los productos a tu lista.</p>
        </div>
      )}

      {scanState === 'error' && (
        <div className="text-center flex flex-col items-center bg-white p-12 rounded-3xl shadow-sm border border-gray-100 max-w-md w-full">
          <div className="bg-red-100 p-5 rounded-full mb-6">
            <AlertCircle size={48} className="text-red-500" />
          </div>
          <h2 className="text-xl font-bold text-red-700">Ups, hubo un problema</h2>
          <p className="text-gray-600 mt-2">{scanErrorMsg}</p>
          <button 
            onClick={() => setScanState('idle')}
            className="mt-8 bg-gray-100 text-gray-800 px-8 py-3 rounded-xl font-bold hover:bg-gray-200 transition"
          >
            Intentar de nuevo
          </button>
        </div>
      )}
    </div>
  );

  // --- Pantalla de Carga ---
  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center">
        <Loader2 size={40} className="text-emerald-500 animate-spin mb-4" />
        <p className="text-gray-500 font-medium">Cargando tu cocina...</p>
      </div>
    );
  }

  // --- Render Principal ---
  return (
    <div className="min-h-screen bg-gray-50 font-sans flex flex-col md:flex-row">
      
      {/* Sidebar - Visible solo en Desktop (md en adelante) */}
      <aside className="hidden md:flex flex-col w-72 bg-white border-r border-gray-200 min-h-screen fixed left-0 top-0">
        <div className="p-8 border-b border-gray-100 flex items-center gap-3">
          <div className="bg-emerald-500 p-2.5 rounded-xl shadow-sm">
            <Home size={28} className="text-white" />
          </div>
          <h1 className="font-extrabold text-2xl text-gray-800">MiHogar</h1>
        </div>
        
        <div className="p-6 flex-1 space-y-3">
          <p className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-4">Menú Principal</p>
          <button 
            onClick={() => setActiveTab('inventory')}
            className={`w-full flex items-center gap-3 px-5 py-4 rounded-2xl transition ${activeTab === 'inventory' ? 'bg-emerald-50 text-emerald-600 font-bold' : 'text-gray-500 hover:bg-gray-50 font-medium'}`}
          >
            <Home size={22} /> Inventario
          </button>
          
          <button 
            onClick={() => setActiveTab('shopping')}
            className={`w-full flex items-center justify-between px-5 py-4 rounded-2xl transition ${activeTab === 'shopping' ? 'bg-emerald-50 text-emerald-600 font-bold' : 'text-gray-500 hover:bg-gray-50 font-medium'}`}
          >
            <div className="flex items-center gap-3">
              <ShoppingCart size={22} /> Lista de Compras
            </div>
            {inventory.filter(i => i.quantity < i.threshold).length > 0 && (
              <span className="bg-red-500 text-white text-xs px-2.5 py-1 rounded-full font-bold shadow-sm">
                {inventory.filter(i => i.quantity < i.threshold).length}
              </span>
            )}
          </button>

          <button 
            onClick={() => setActiveTab('scan')}
            className={`w-full flex items-center gap-3 px-5 py-4 rounded-2xl transition ${activeTab === 'scan' ? 'bg-emerald-50 text-emerald-600 font-bold' : 'text-gray-500 hover:bg-gray-50 font-medium'}`}
          >
            <Camera size={22} /> Escáner IA
          </button>
        </div>

        <div className="p-8 border-t border-gray-100 bg-gray-50/50">
          <p className="text-xs text-gray-400 font-medium">Familia ID Conectada:</p>
          <p className="text-sm font-mono text-gray-700 font-bold mt-1 bg-white p-2 rounded border border-gray-200 text-center">{user?.uid?.substring(0,8)}</p>
        </div>
      </aside>

      {/* Header - Visible solo en Mobile */}
      <header className="md:hidden bg-white px-5 py-4 border-b border-gray-100 sticky top-0 z-10 flex justify-between items-center shadow-sm">
        <div className="flex items-center gap-2">
          <div className="bg-emerald-500 p-1.5 rounded-lg">
            <Home size={20} className="text-white" />
          </div>
          <h1 className="font-extrabold text-lg text-gray-800">MiHogar</h1>
        </div>
        <div className="text-xs text-gray-500 bg-gray-100 px-3 py-1.5 rounded-full font-mono font-medium">
          ID: {user?.uid?.substring(0,4)}
        </div>
      </header>

      {/* Contenido Principal */}
      <main className="flex-1 md:ml-72 p-4 md:p-10 pb-28 md:pb-10 min-h-screen">
        <div className="max-w-7xl mx-auto">
          {activeTab === 'inventory' && renderInventory()}
          {activeTab === 'shopping' && renderShoppingList()}
          {activeTab === 'scan' && renderScanner()}
        </div>
      </main>

      {/* Modal para Agregar Manualmente */}
      {showAddModal && (
        <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-4">
          <div className="bg-white rounded-t-3xl sm:rounded-3xl w-full max-w-md p-6 sm:p-8 animate-in slide-in-from-bottom-10 shadow-2xl">
            <h3 className="text-2xl font-bold text-gray-800 mb-6">Agregar Producto</h3>
            <form onSubmit={handleAddItem}>
              <div className="space-y-5">
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">Nombre del producto</label>
                  <input 
                    type="text" 
                    required
                    placeholder="Ej. Arroz, Leche, Jabón..."
                    className="w-full border border-gray-300 rounded-xl p-4 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 transition bg-gray-50 focus:bg-white"
                    value={newItem.name}
                    onChange={e => setNewItem({...newItem, name: e.target.value})}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-bold text-gray-700 mb-2">Cantidad Actual</label>
                    <input 
                      type="number" 
                      min="0"
                      required
                      className="w-full border border-gray-300 rounded-xl p-4 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 transition bg-gray-50 focus:bg-white"
                      value={newItem.quantity}
                      onChange={e => setNewItem({...newItem, quantity: e.target.value})}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-gray-700 mb-2">Mínimo Ideal</label>
                    <input 
                      type="number" 
                      min="1"
                      required
                      className="w-full border border-gray-300 rounded-xl p-4 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 transition bg-gray-50 focus:bg-white"
                      value={newItem.threshold}
                      onChange={e => setNewItem({...newItem, threshold: e.target.value})}
                    />
                  </div>
                </div>
              </div>
              <div className="flex gap-3 mt-8">
                <button 
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 p-4 rounded-xl font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 transition"
                >
                  Cancelar
                </button>
                <button 
                  type="submit"
                  className="flex-1 p-4 rounded-xl font-bold text-white bg-emerald-500 hover:bg-emerald-600 shadow-md transition"
                >
                  Guardar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Navegación Inferior - Visible solo en Mobile */}
      <nav className="md:hidden fixed bottom-0 w-full bg-white border-t border-gray-200 px-6 py-3 flex justify-between items-center pb-safe z-20 shadow-[0_-4px_20px_rgba(0,0,0,0.05)]">
        <button 
          onClick={() => setActiveTab('inventory')}
          className={`flex flex-col items-center gap-1 ${activeTab === 'inventory' ? 'text-emerald-500' : 'text-gray-400 hover:text-gray-600'}`}
        >
          <Home size={24} />
          <span className="text-[10px] font-bold">Inventario</span>
        </button>
        
        <button 
          onClick={() => setActiveTab('scan')}
          className={`flex flex-col items-center justify-center bg-emerald-500 text-white rounded-full p-4 -mt-8 shadow-lg shadow-emerald-200 active:scale-95 transition ${activeTab === 'scan' ? 'ring-4 ring-emerald-100' : ''}`}
        >
          <Camera size={28} />
        </button>
        
        <button 
          onClick={() => setActiveTab('shopping')}
          className={`flex flex-col items-center gap-1 ${activeTab === 'shopping' ? 'text-emerald-500' : 'text-gray-400 hover:text-gray-600'}`}
        >
          <div className="relative">
            <ShoppingCart size={24} />
            {inventory.filter(i => i.quantity < i.threshold).length > 0 && (
              <span className="absolute -top-1 -right-1 bg-red-500 w-3.5 h-3.5 rounded-full border-2 border-white"></span>
            )}
          </div>
          <span className="text-[10px] font-bold">Compras</span>
        </button>
      </nav>
      
    </div>
  );
}