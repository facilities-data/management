(() => {
    const modal = document.getElementById("barcode-scanner-modal");
    const video = document.getElementById("barcode-video");
    const status = document.getElementById("barcode-scan-status");
    const errorBox = document.getElementById("barcode-scan-error");
    const torchButton = document.getElementById("barcode-torch-toggle");
    const zoomControl = document.getElementById("barcode-zoom-control");
    const zoomSlider = document.getElementById("barcode-zoom");
    const zoomValue = document.getElementById("barcode-zoom-value");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const enhancedCanvas = document.createElement("canvas");
    const enhancedContext = enhancedCanvas.getContext("2d", { willReadFrequently: true });

    let stream = null;
    let detector = null;
    let animationFrame = null;
    let scanTarget = "assets";
    let detecting = false;
    let torchAvailable = false;
    let torchEnabled = false;
    let zoomCapabilities = null;

    function setStatus(message, success = false) {
        if (status) {
            status.textContent = message;
            status.classList.toggle("is-success", success);
        }
    }

    function stopScanner() {
        if (animationFrame !== null) {
            cancelAnimationFrame(animationFrame);
            animationFrame = null;
        }

        stream?.getTracks().forEach(track => track.stop());
        stream = null;
        detecting = false;
        torchAvailable = false;
        torchEnabled = false;
        zoomCapabilities = null;
        if (torchButton) {
            torchButton.hidden = true;
            torchButton.textContent = "Turn flashlight on";
            torchButton.setAttribute("aria-pressed", "false");
        }
        if (zoomControl) zoomControl.hidden = true;

        if (video) {
            video.pause();
            video.srcObject = null;
        }
    }

    function closeScanner() {
        stopScanner();
        modal?.classList.remove("open");
    }

    function showDetectedCode(value) {
        const search = document.getElementById(
            scanTarget === "safety" ? "safety-equipment-search" : "asset-search"
        );

        if (search) {
            search.value = value;
            search.dispatchEvent(new Event("input", { bubbles: true }));
        }

        setStatus(`Barcode detected: ${value}`, true);
        stopScanner();
        modal?.classList.remove("open");

        window.setTimeout(() => {
            const recordModalId = scanTarget === "safety"
                ? "safety-equipment-modal"
                : "asset-modal";
            const recordModal = document.getElementById(recordModalId);

            try {
                if (typeof window.openBarcodeRecord === "function") {
                    window.openBarcodeRecord(scanTarget, value);
                } else {
                    const tag = document.getElementById(
                        scanTarget === "safety" ? "safety-equipment-tag" : "asset-tag"
                    );
                    if (tag) tag.value = value;
                }
            } catch (openError) {
                console.error("Unable to open the barcode record:", openError);
            } finally {
                recordModal?.classList.add("open");
            }
        }, 0);
    }

    async function scanFrame() {
        if (!stream || !detector || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
            if (stream) animationFrame = requestAnimationFrame(scanFrame);
            return;
        }

        if (detecting) {
            animationFrame = requestAnimationFrame(scanFrame);
            return;
        }

        detecting = true;
        try {
            const width = video.videoWidth;
            const height = video.videoHeight;
            if (width && height) {
                // Check the entire camera view first so barcodes anywhere in frame are eligible.
                canvas.width = width;
                canvas.height = height;
                context.drawImage(video, 0, 0, width, height);

                let results = await detector.detect(canvas);
                let code = results.find(result => result.rawValue)?.rawValue;

                // A larger, high-contrast grayscale pass helps small, dim, or shadowed labels.
                if (!code) {
                    enhancedCanvas.width = Math.min(width * 2, 2560);
                    enhancedCanvas.height = Math.min(height * 2, 2560);
                    enhancedContext.filter = "grayscale(1) contrast(1.8) brightness(1.2)";
                    enhancedContext.drawImage(canvas, 0, 0, enhancedCanvas.width, enhancedCanvas.height);
                    enhancedContext.filter = "none";
                    results = await detector.detect(enhancedCanvas);
                    code = results.find(result => result.rawValue)?.rawValue;
                }

                // Also retry a central crop enlarged to camera-readable detail.
                if (!code) {
                    const cropWidth = Math.round(width * 0.8);
                    const cropHeight = Math.round(height * 0.8);
                    const cropX = Math.round((width - cropWidth) / 2);
                    const cropY = Math.round((height - cropHeight) / 2);
                    canvas.width = cropWidth;
                    canvas.height = cropHeight;
                    context.drawImage(video, cropX, cropY, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
                    enhancedCanvas.width = cropWidth * 2;
                    enhancedCanvas.height = cropHeight * 2;
                    enhancedContext.filter = "grayscale(1) contrast(2.2) brightness(1.35)";
                    enhancedContext.drawImage(canvas, 0, 0, enhancedCanvas.width, enhancedCanvas.height);
                    enhancedContext.filter = "none";
                    results = await detector.detect(enhancedCanvas);
                    code = results.find(result => result.rawValue)?.rawValue;
                }

                if (code) {
                    showDetectedCode(code);
                    return;
                }
            }
        } catch (scanError) {
            console.warn("Barcode scan frame could not be decoded:", scanError);
        } finally {
            detecting = false;
        }

        if (stream) {
            setStatus("Scanning full view… move closer, keep the barcode sharp, and avoid glare.");
            animationFrame = requestAnimationFrame(scanFrame);
        }
    }

    async function startScanner(target) {
        scanTarget = target;
        stopScanner();
        if (!modal || !video) return;

        modal.classList.add("open");
        errorBox?.classList.remove("visible");
        if (errorBox) errorBox.textContent = "";
        setStatus("Starting camera…");

        if (!("BarcodeDetector" in window)) {
            setStatus("Barcode scanning is not supported by this browser.");
            if (errorBox) {
                errorBox.textContent = "Try a supported browser on a secure (HTTPS) page, or enter the barcode manually.";
                errorBox.classList.add("visible");
            }
            return;
        }

        try {
            const supported = typeof BarcodeDetector.getSupportedFormats === "function"
                ? await BarcodeDetector.getSupportedFormats()
                : [];
            const wanted = [
                "code_128", "code_39", "code_93", "codabar", "ean_13", "ean_8",
                "itf", "upc_a", "upc_e", "qr_code", "data_matrix", "pdf417", "aztec"
            ];
            const formats = supported.length
                ? wanted.filter(format => supported.includes(format))
                : undefined;

            detector = formats?.length
                ? new BarcodeDetector({ formats })
                : new BarcodeDetector();

            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: {
                        facingMode: { ideal: "environment" },
                        width: { ideal: 1920 },
                        height: { ideal: 1080 },
                        focusMode: { ideal: "continuous" }
                    }
                });
            } catch (cameraError) {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } }
                });
            }

            video.srcObject = stream;
            await video.play();

            const track = stream.getVideoTracks()[0];
            const capabilities = track?.getCapabilities?.();
            const cameraModes = {};
            ["focusMode", "exposureMode", "whiteBalanceMode"].forEach(name => {
                if (capabilities?.[name]?.includes("continuous")) cameraModes[name] = "continuous";
            });
            if (Object.keys(cameraModes).length) {
                try {
                    await track.applyConstraints({ advanced: [cameraModes] });
                } catch (constraintError) {
                    console.info("Camera will use its default focus and exposure modes.");
                }
            }

            torchAvailable = Boolean(capabilities?.torch);
            if (torchButton && torchAvailable) torchButton.hidden = false;

            zoomCapabilities = capabilities?.zoom || null;
            if (zoomControl && zoomSlider && zoomCapabilities) {
                const minZoom = zoomCapabilities.min ?? 1;
                const maxZoom = zoomCapabilities.max ?? minZoom;
                if (maxZoom > minZoom) {
                    zoomSlider.min = minZoom;
                    zoomSlider.max = maxZoom;
                    zoomSlider.step = zoomCapabilities.step || 0.1;
                    zoomSlider.value = Math.min(maxZoom, Math.max(minZoom, 1));
                    zoomControl.hidden = false;
                    if (zoomValue) zoomValue.textContent = `${Number(zoomSlider.value).toFixed(1)}×`;
                }
            }

            setStatus("Scanning full view… move closer, keep the barcode sharp, and avoid glare.");
            animationFrame = requestAnimationFrame(scanFrame);
        } catch (cameraError) {
            console.error("Unable to start barcode scanner:", cameraError);
            stopScanner();
            setStatus("Camera could not be started.");

            if (errorBox) {
                const message = cameraError?.name === "NotAllowedError"
                    ? "Allow camera access in your browser settings, then try again."
                    : cameraError?.name === "NotFoundError"
                        ? "No camera was found on this device."
                        : "Check that camera access is available and the page is using HTTPS.";
                errorBox.textContent = message;
                errorBox.classList.add("visible");
            }
        }
    }

    torchButton?.addEventListener("click", async () => {
        const track = stream?.getVideoTracks()[0];
        if (!track || !torchAvailable) return;

        try {
            torchEnabled = !torchEnabled;
            await track.applyConstraints({ advanced: [{ torch: torchEnabled }] });
            torchButton.textContent = torchEnabled ? "Turn flashlight off" : "Turn flashlight on";
            torchButton.setAttribute("aria-pressed", String(torchEnabled));
        } catch (torchError) {
            torchEnabled = false;
            torchButton.setAttribute("aria-pressed", "false");
            setStatus("The camera could not change its flashlight setting. Try adjusting the room lighting.");
        }
    });

    zoomSlider?.addEventListener("input", async () => {
        const track = stream?.getVideoTracks()[0];
        if (!track || !zoomCapabilities) return;
        if (zoomValue) zoomValue.textContent = `${Number(zoomSlider.value).toFixed(1)}×`;
        try {
            await track.applyConstraints({ advanced: [{ zoom: Number(zoomSlider.value) }] });
        } catch (zoomError) {
            setStatus("Camera zoom is unavailable; move the camera closer to the barcode.");
        }
    });

    document.addEventListener("click", event => {
        const assetButton = event.target.closest("#scan-asset-barcode");
        const safetyButton = event.target.closest("#scan-safety-barcode");
        const closeButton = event.target.closest("#close-barcode-scanner");

        if (assetButton || safetyButton) {
            event.preventDefault();
            event.stopImmediatePropagation();
            startScanner(safetyButton ? "safety" : "assets");
            return;
        }

        if (closeButton || event.target === modal) {
            event.preventDefault();
            event.stopImmediatePropagation();
            closeScanner();
        }
    }, true);

    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && modal?.classList.contains("open")) closeScanner();
    });
})();
