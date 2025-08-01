import React, { useState, useEffect, useRef } from 'react'; 
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, collection, addDoc, query, onSnapshot, serverTimestamp } from 'firebase/firestore';
import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// Define global variables for Canvas environment
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-app-id';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {};
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;

// Utility function to convert ArrayBuffer to Base64
function arrayBufferToBase64(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
}

// Utility function for exponential backoff
const exponentialBackoffFetch = async (url, options, retries = 5, delay = 1000) => {
    try {
        const response = await fetch(url, options);
        if (!response.ok) {
            throw new Error(HTTP error! status: ${response.status});
        }
        return response;
    } catch (error) {
        if (retries > 0) {
            console.warn(Fetch failed, retrying in ${delay / 1000}s... (${retries} retries left));
            await new Promise(res => setTimeout(res, delay));
            return exponentialBackoffFetch(url, options, retries - 1, delay * 2);
        } else {
            throw error;
        }
    }
};

const App = () => {
    const [selectedFile, setSelectedFile] = useState(null);
    const [filePreviewUrl, setFilePreviewUrl] = useState(null);
    const [analysisResult, setAnalysisResult] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [analysisHistory, setAnalysisHistory] = useState([]);
    const [db, setDb] = useState(null);
    const [auth, setAuth] = useState(null);
    const [userId, setUserId] = useState(null);
    const [isAuthReady, setIsAuthReady] = useState(false);
    const fileInputRef = useRef(null);
    const threeJsCanvasRef = useRef(null);
    const [threeDModel, setThreeDModel] = useState(null);
    const [generatedImages, setGeneratedImages] = useState([]);

    // Initialize Firebase and handle authentication
    useEffect(() => {
        try {
            const app = initializeApp(firebaseConfig);
            const firestore = getFirestore(app);
            const authInstance = getAuth(app);
            setDb(firestore);
            setAuth(authInstance);

            const unsubscribe = onAuthStateChanged(authInstance, async (user) => {
                if (user) {
                    setUserId(user.uid);
                } else {
                    // Sign in anonymously if no token is provided or user logs out
                    try {
                        if (initialAuthToken) {
                            await signInWithCustomToken(authInstance, initialAuthToken);
                        } else {
                            await signInAnonymously(authInstance);
                        }
                        setUserId(authInstance.currentUser?.uid || crypto.randomUUID()); // Fallback for anonymous
                    } catch (error) {
                        console.error("Firebase authentication failed:", error);
                        setAnalysisResult("Error: Could not authenticate with Firebase. Please try again.");
                        setUserId(crypto.randomUUID()); // Use a random ID if auth fails
                    }
                }
                setIsAuthReady(true);
            });

            return () => unsubscribe();
        } catch (error) {
            console.error("Firebase initialization failed:", error);
            setAnalysisResult("Error: Could not initialize Firebase. Please check configuration.");
            setIsAuthReady(true); // Mark as ready even on error to prevent infinite loading
        }
    }, []);

    // Fetch analysis history from Firestore
    useEffect(() => {
        if (db && isAuthReady) {
            const analysesCollectionRef = collection(db, artifacts/${appId}/public/data/defectAnalyses);
            const q = query(analysesCollectionRef);

            const unsubscribe = onSnapshot(q, (snapshot) => {
                const history = snapshot.docs.map(doc => ({
                    id: doc.id,
                    ...doc.data()
                }));
                history.sort((a, b) => (b.timestamp?.toDate() || 0) - (a.timestamp?.toDate() || 0));
                setAnalysisHistory(history);
            }, (error) => {
                console.error("Error fetching analysis history:", error);
                setAnalysisResult("Error: Could not load analysis history.");
            });

            return () => unsubscribe();
        }
    }, [db, isAuthReady, userId]);

    const handleFileChange = (event) => {
        const file = event.target.files[0];
        if (file) {
            setSelectedFile(file);
            setFilePreviewUrl(URL.createObjectURL(file));
            setAnalysisResult(''); // Clear previous result
            setGeneratedImages([]);
            setThreeDModel(null);
        } else {
            setSelectedFile(null);
            setFilePreviewUrl(null);
            setThreeDModel(null);
        }
    };

    // Use a separate useEffect for the 3D canvas initialization
    useEffect(() => {
        if (threeJsCanvasRef.current && selectedFile && selectedFile.name.match(/\.(obj|gltf|glb|stl|ply)$/i)) {
            // Set up scene, camera, and renderer for 3D model display
            const scene = new THREE.Scene();
            scene.background = new THREE.Color(0xf0f0f0);
            const camera = new THREE.PerspectiveCamera(75, threeJsCanvasRef.current.clientWidth / threeJsCanvasRef.current.clientHeight, 0.1, 1000);
            const renderer = new THREE.WebGLRenderer({ canvas: threeJsCanvasRef.current, antialias: true, preserveDrawingBuffer: true });
            renderer.setSize(threeJsCanvasRef.current.clientWidth, threeJsCanvasRef.current.clientHeight);

            const controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            controls.dampingFactor = 0.25;

            // Add lighting
            const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
            scene.add(ambientLight);
            const directionalLight = new THREE.DirectionalLight(0xffffff, 0.5);
            directionalLight.position.set(0, 1, 0);
            scene.add(directionalLight);

            // Load the 3D model
            let loader;
            const fileExtension = selectedFile.name.split('.').pop().toLowerCase();
            if (fileExtension === 'obj') {
                loader = new OBJLoader();
            } else if (fileExtension === 'gltf' || fileExtension === 'glb') {
                loader = new GLTFLoader();
            } else if (fileExtension === 'stl') {
                loader = new STLLoader();
            } else if (fileExtension === 'ply') {
                loader = new PLYLoader();
            }

            if (loader) {
                const reader = new FileReader();
                reader.onload = (event) => {
                    const arrayBuffer = event.target.result;
                    if (fileExtension === 'stl' || fileExtension === 'ply') {
                        const geometry = loader.parse(arrayBuffer);
                        const material = new THREE.MeshStandardMaterial({ color: 0x808080, metalness: 0.5, roughness: 0.5 });
                        const model = new THREE.Mesh(geometry, material);
                        scene.add(model);
                        setThreeDModel(model);
                        
                        const box = new THREE.Box3().setFromObject(model);
                        const center = box.getCenter(new THREE.Vector3());
                        const size = box.getSize(new THREE.Vector3());
                        const maxDim = Math.max(size.x, size.y, size.z);
                        model.position.sub(center);
                        
                        camera.position.z = maxDim * 1.5;
                        controls.target.copy(model.position);
                        controls.update();
                    } else { // obj, gltf, glb
                        loader.parse(arrayBuffer, filePreviewUrl, (obj) => {
                            let model;
                            if (obj.scene) {
                                model = obj.scene;
                            } else {
                                model = obj;
                            }
                            scene.add(model);
                            setThreeDModel(model);
    
                            // Center the model in the scene
                            const box = new THREE.Box3().setFromObject(model);
                            const center = box.getCenter(new THREE.Vector3());
                            const size = box.getSize(new THREE.Vector3());
                            const maxDim = Math.max(size.x, size.y, size.z);
                            model.position.sub(center);
                            
                            camera.position.z = maxDim * 1.5;
                            controls.target.copy(model.position);
                            controls.update();
                        }, undefined, (error) => {
                            console.error('Error loading 3D model', error);
                            setAnalysisResult('Error loading 3D model. Please check the file format.');
                        });
                    }
                };
                reader.readAsArrayBuffer(selectedFile);
            }

            // Animation loop for 3D viewer
            const animate = () => {
                requestAnimationFrame(animate);
                controls.update();
                renderer.render(scene, camera);
            };
            animate();

            // Handle window resize
            const handleResize = () => {
                const width = threeJsCanvasRef.current.clientWidth;
                const height = threeJsCanvasRef.current.clientHeight;
                renderer.setSize(width, height);
                camera.aspect = width / height;
                camera.updateProjectionMatrix();
            };
            window.addEventListener('resize', handleResize);

            return () => {
                window.removeEventListener('resize', handleResize);
                controls.dispose();
                renderer.dispose();
            };
        }
    }, [threeJsCanvasRef, selectedFile]);


    const process3DFile = async () => {
        if (!threeDModel) {
            setAnalysisResult('Please wait for the 3D model to load or upload a valid 3D file.');
            return;
        }

        setIsLoading(true);
        setAnalysisResult('Generating images from 3D model...');

        try {
            const tempRenderer = new THREE.WebGLRenderer({ antialias: true });
            const box = new THREE.Box3().setFromObject(threeDModel);
            const center = box.getCenter(new THREE.Vector3());
            const size = box.getSize(new THREE.Vector3());
            const maxDim = Math.max(size.x, size.y, size.z);

            const canvasSize = 512;
            tempRenderer.setSize(canvasSize, canvasSize);

            const views = [
                { position: new THREE.Vector3(0, 0, maxDim * 1.5), up: new THREE.Vector3(0, 1, 0), lookAt: center, name: "Front" },
                { position: new THREE.Vector3(0, 0, -maxDim * 1.5), up: new THREE.Vector3(0, 1, 0), lookAt: center, name: "Back" },
                { position: new THREE.Vector3(0, maxDim * 1.5, 0), up: new THREE.Vector3(0, 0, 1), lookAt: center, name: "Top" },
                { position: new THREE.Vector3(0, -maxDim * 1.5, 0), up: new THREE.Vector3(0, 0, -1), lookAt: center, name: "Bottom" },
                { position: new THREE.Vector3(maxDim * 1.5, 0, 0), up: new THREE.Vector3(0, 1, 0), lookAt: center, name: "Right" },
                { position: new THREE.Vector3(-maxDim * 1.5, 0, 0), up: new THREE.Vector3(0, 1, 0), lookAt: center, name: "Left" },
            ];

            const scene = new THREE.Scene();
            scene.background = new THREE.Color(0xf0f0f0);
            scene.add(threeDModel.clone()); // Use a clone to not interfere with the main viewer scene
            const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
            scene.add(ambientLight);
            const directionalLight = new THREE.DirectionalLight(0xffffff, 0.5);
            directionalLight.position.set(0, 1, 0);
            scene.add(directionalLight);

            const capturedImages = [];
            for (const view of views) {
                const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000);
                camera.position.copy(view.position);
                camera.up.copy(view.up);
                camera.lookAt(view.lookAt);
                tempRenderer.render(scene, camera);
                const imageDataUrl = tempRenderer.domElement.toDataURL('image/png');
                capturedImages.push({ imageDataUrl, viewName: view.name });
            }
            setGeneratedImages(capturedImages);
            tempRenderer.dispose();

            // Now, analyze each of the captured images
            const fullAnalysis = [];
            for (const image of capturedImages) {
                const base64ImageData = image.imageDataUrl.split(',')[1];
                setAnalysisResult(Analyzing ${image.viewName} view...);

                const prompt = Analyze this image of a manufacturing part from a ${image.viewName} view for defects. Specifically, identify if there are any:
                - Scratches
                - Miscoloring
                - Burns
                - Broken parts
                - Disfigured areas
                Provide a concise summary of any detected defects. If no defects are found, state that the item appears to be in good condition.;
    
                const payload = {
                    contents: [
                        {
                            role: "user",
                            parts: [
                                { text: prompt },
                                {
                                    inlineData: {
                                        mimeType: 'image/png',
                                        data: base64ImageData
                                    }
                                }
                            ]
                        }
                    ],
                };

                const apiKey = "";
                const apiUrl = https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=${apiKey};

                const response = await exponentialBackoffFetch(apiUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                const result = await response.json();
                const analysisText = (result.candidates && result.candidates.length > 0 && result.candidates[0].content && result.candidates[0].content.parts && result.candidates[0].content.parts.length > 0)
                    ? result.candidates[0].content.parts[0].text
                    : "Could not get a valid analysis result from the AI.";

                fullAnalysis.push({
                    viewName: image.viewName,
                    analysisText: analysisText,
                    imageDataUrl: image.imageDataUrl
                });
            }

            setAnalysisResult("Analysis complete.");

            // Save analysis to Firestore
            if (db && userId) {
                const analysesCollectionRef = collection(db, artifacts/${appId}/public/data/defectAnalyses);
                await addDoc(analysesCollectionRef, {
                    userId: userId,
                    fileName: selectedFile.name,
                    analysisType: '3D',
                    analyses: fullAnalysis,
                    timestamp: serverTimestamp()
                });
            }

        } catch (error) {
            console.error("Error during 3D file processing or analysis:", error);
            setAnalysisResult(An error occurred: ${error.message}. Please try again.);
        } finally {
            setIsLoading(false);
        }
    };

    const handleAnalyze = () => {
        const fileExtension = selectedFile?.name.split('.').pop().toLowerCase();
        if (fileExtension && (fileExtension === 'obj' || fileExtension === 'gltf' || fileExtension === 'glb' || fileExtension === 'stl' || fileExtension === 'ply')) {
            process3DFile();
        } else if (selectedFile && selectedFile.type.startsWith('image')) {
            analyzeImage(); // Keep original image analysis function for backward compatibility
        } else {
            setAnalysisResult("Please upload a supported file type (.jpg, .png, .obj, .gltf, .glb, .stl, .ply).");
        }
    };

    const analyzeImage = async () => {
        // The previous single-image analysis logic remains here for images
        if (!selectedFile) {
            setAnalysisResult("Please upload an image first.");
            return;
        }

        setIsLoading(true);
        setAnalysisResult('');

        try {
            const reader = new FileReader();
            reader.onloadend = async () => {
                const base64ImageData = arrayBufferToBase64(reader.result);

                const prompt = Analyze this image for manufacturing defects. Specifically, identify if there are any:
                - Scratches
                - Miscoloring
                - Burns
                - Broken parts
                - Disfigured areas
                Provide a concise summary of any detected defects. If no defects are found, state that the item appears to be in good condition.;

                const payload = {
                    contents: [
                        {
                            role: "user",
                            parts: [
                                { text: prompt },
                                {
                                    inlineData: {
                                        mimeType: selectedFile.type,
                                        data: base64ImageData
                                    }
                                }
                            ]
                        }
                    ],
                };

                const apiKey = ""; // Canvas will provide this at runtime. DO NOT change this line.
                const apiUrl = https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=${apiKey};

                const response = await exponentialBackoffFetch(apiUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                const result = await response.json();

                if (result.candidates && result.candidates.length > 0 &&
                    result.candidates[0].content && result.candidates[0].content.parts &&
                    result.candidates[0].content.parts.length > 0) {
                    const text = result.candidates[0].content.parts[0].text;
                    setAnalysisResult(text);

                    // Save analysis to Firestore
                    if (db && userId) {
                        const analysesCollectionRef = collection(db, artifacts/${appId}/public/data/defectAnalyses);
                        await addDoc(analysesCollectionRef, {
                            userId: userId,
                            fileName: selectedFile.name,
                            analysisType: '2D',
                            analyses: [{ viewName: 'Single Image', analysisText: text, imageDataUrl: filePreviewUrl }],
                            timestamp: serverTimestamp()
                        });
                    }
                } else {
                    setAnalysisResult("Could not get a valid analysis result from the AI. Please try again.");
                    console.error("Unexpected AI response structure:", result);
                }

            };
            reader.readAsArrayBuffer(selectedFile);

        } catch (error) {
            console.error("Error during image analysis:", error);
            setAnalysisResult(An error occurred during analysis: ${error.message}. Please try again.);
        } finally {
            setIsLoading(false);
        }
    };


    return (
        <div className="min-h-screen bg-gradient-to-br from-gray-100 to-gray-300 font-sans text-gray-800 flex flex-col items-center p-4 sm:p-6 lg:p-8">
            <script src="https://cdn.tailwindcss.com"></script>
            <script type="importmap">
                {
                {
                    "imports": {
                        "three": "https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.module.min.js",
                        "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.128.0/examples/jsm/"
                    }
                }
                }
            </script>
            <script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
            <script src="https://cdn.jsdelivr.net/npm/three@0.128.0/examples/jsm/loaders/OBJLoader.js"></script>
            <script src="https://cdn.jsdelivr.net/npm/three@0.128.0/examples/jsm/loaders/GLTFLoader.js"></script>
            <script src="https://cdn.jsdelivr.net/npm/three@0.128.0/examples/jsm/loaders/STLLoader.js"></script>
            <script src="https://cdn.jsdelivr.net/npm/three@0.128.0/examples/jsm/loaders/PLYLoader.js"></script>
            <script src="https://cdn.jsdelivr.net/npm/three@0.128.0/examples/jsm/controls/OrbitControls.js"></script>
            <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet" />

            {/* Global styles for Inter font */}
            <style>
                {
                body {
                    font-family: 'Inter', sans-serif;
                }
                }
            </style>

            <header className="w-full max-w-6xl bg-white p-6 rounded-xl shadow-lg mb-8 text-center">
                <h1 className="text-4xl font-extrabold text-blue-700 mb-2">Manufacturing Quality Inspector</h1>
                <p className="text-lg text-gray-600">Upload an image or a 3D model to identify defects.</p>
                <p className="text-sm text-gray-500 mt-2">Your User ID: <span className="font-mono bg-gray-100 px-2 py-1 rounded-md">{userId || 'Loading...'}</span></p>
            </header>

            <main className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-2 gap-8">
                {/* File Upload and Analysis Section */}
                <section className="bg-white p-6 rounded-xl shadow-lg flex flex-col items-center">
                    <h2 className="text-2xl font-bold text-gray-700 mb-4">Upload File for Analysis</h2>

                    <div className="w-full mb-6">
                        <label htmlFor="file-upload" className="block text-sm font-medium text-gray-700 mb-2">
                            Select an Image (.jpg, .png) or a 3D Model (.obj, .gltf, .glb, .stl, .ply)
                        </label>
                        <input
                            id="file-upload"
                            type="file"
                            accept="image/*,.obj,.gltf,.glb,.stl,.ply"
                            onChange={handleFileChange}
                            ref={fileInputRef}
                            className="block w-full text-sm text-gray-500
                                file:mr-4 file:py-2 file:px-4
                                file:rounded-full file:border-0
                                file:text-sm file:font-semibold
                                file:bg-blue-50 file:text-blue-700
                                hover:file:bg-blue-100 cursor-pointer"
                        />
                    </div>

                    {filePreviewUrl && selectedFile?.type.startsWith('image') && (
                        <div className="mb-6 w-full max-h-96 overflow-hidden rounded-lg border border-gray-200 shadow-sm flex justify-center items-center bg-gray-50">
                            <img
                                src={filePreviewUrl}
                                alt="Image Preview"
                                className="max-w-full max-h-full object-contain rounded-lg"
                                onError={(e) => { e.target.onerror = null; e.target.src = "https://placehold.co/400x300/E0E7FF/4338CA?text=Image+Load+Error"; }}
                            />
                        </div>
                    )}

                    {filePreviewUrl && selectedFile?.name.match(/\.(obj|gltf|glb|stl|ply)$/i) && (
                         <div className="mb-6 w-full h-96 rounded-lg border border-gray-200 shadow-sm flex justify-center items-center bg-gray-50">
                            <canvas ref={threeJsCanvasRef} className="w-full h-full rounded-lg"></canvas>
                         </div>
                    )}
                    
                    {generatedImages.length > 0 && (
                        <div className="mb-6 w-full grid grid-cols-2 md:grid-cols-3 gap-4">
                            {generatedImages.map((img, index) => (
                                <div key={index} className="flex flex-col items-center">
                                    <img src={img.imageDataUrl} alt={View ${img.viewName}} className="w-full h-auto rounded-lg border border-gray-200" />
                                    <span className="text-xs text-gray-500 mt-1">{img.viewName} View</span>
                                </div>
                            ))}
                        </div>
                    )}

                    <button
                        onClick={handleAnalyze}
                        disabled={!selectedFile || isLoading}
                        className={w-full py-3 px-6 rounded-full text-lg font-semibold transition-all duration-300
                            ${!selectedFile || isLoading
                                ? 'bg-gray-400 text-gray-700 cursor-not-allowed'
                                : 'bg-gradient-to-r from-blue-500 to-blue-700 text-white shadow-md hover:from-blue-600 hover:to-blue-800 hover:shadow-lg transform hover:-translate-y-0.5'
                            } flex items-center justify-center}
                    >
                        {isLoading ? (
                            <svg className="animate-spin -ml-1 mr-3 h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                            </svg>
                        ) : (
                            'Analyze File'
                        )}
                    </button>

                    {analysisResult && (
                        <div className="mt-6 w-full p-4 bg-blue-50 border border-blue-200 text-blue-800 rounded-lg shadow-inner">
                            <h3 className="font-bold text-lg mb-2">Analysis Result:</h3>
                            <p className="whitespace-pre-wrap">{analysisResult}</p>
                        </div>
                    )}
                </section>

                {/* Analysis History Section */}
                <section className="bg-white p-6 rounded-xl shadow-lg">
                    <h2 className="text-2xl font-bold text-gray-700 mb-4">Analysis History</h2>
                    {analysisHistory.length === 0 ? (
                        <p className="text-gray-500">No analysis history yet. Upload an image or 3D file to get started!</p>
                    ) : (
                        <div className="space-y-6 max-h-96 overflow-y-auto pr-2">
                            {analysisHistory.map((entry) => (
                                <div key={entry.id} className="p-4 bg-gray-50 rounded-lg shadow-sm border border-gray-100">
                                    <p className="text-sm text-gray-600 mb-2">
                                        File: <span className="font-medium text-gray-800">{entry.fileName || 'N/A'}</span>
                                        {entry.timestamp ?  | ${new Date(entry.timestamp.toDate()).toLocaleString()} : ''}
                                    </p>
                                    <p className="text-xs text-gray-400 mb-2">By User: {entry.userId}</p>

                                    {entry.analysisType === '2D' ? (
                                        <div className="flex items-start">
                                            <div className="flex-shrink-0 w-24 h-24 mr-4 rounded-md overflow-hidden border border-gray-200 bg-gray-100 flex items-center justify-center">
                                                <img src={entry.analyses[0].imageDataUrl} alt="Analyzed Image" className="w-full h-full object-contain" />
                                            </div>
                                            <p className="text-sm text-gray-800 flex-grow whitespace-pre-wrap">{entry.analyses[0].analysisText}</p>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mb-4">
                                                {entry.analyses.map((analysis, index) => (
                                                    <div key={index} className="flex flex-col items-center">
                                                        <img src={analysis.imageDataUrl} alt={View ${analysis.viewName}} className="w-full h-auto rounded-lg border border-gray-200" />
                                                        <span className="text-xs text-gray-500 mt-1">{analysis.viewName}</span>
                                                    </div>
                                                ))}
                                            </div>
                                            {entry.analyses.map((analysis, index) => (
                                                <div key={index} className="mb-4">
                                                    <h4 className="text-sm font-semibold text-gray-700 mb-1">{analysis.viewName} Analysis:</h4>
                                                    <p className="text-sm text-gray-800 whitespace-pre-wrap">{analysis.analysisText}</p>
                                                </div>
                                            ))}
                                        </>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            </main>

            <footer className="w-full max-w-6xl mt-8 p-4 text-center text-gray-500 text-sm">
                &copy; {new Date().getFullYear()} Manufacturing Quality Inspector. All rights reserved.
            </footer>
        </div>
    );
};

export default App;