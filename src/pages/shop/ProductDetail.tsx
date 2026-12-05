import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useParams, Link, useNavigate, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import Navbar from '../../components/Navbar'
import Footer from '../../components/Footer'
import { useCart, type CartProduct } from '../../context/CartContext'
import {
    getProductBySlug,
    getRelatedProducts,
    getProductCalibers,
    getProductEyeHygieneVariants,
    type Product,
    type MMCaliber,
    type EyeHygieneVariant
} from '../../services/productsService'
import { addItemToCart, updateCartItem, type AddToCartRequest } from '../../services/cartService'
import { getProductImageUrl, getVariantImageUrl, getContactLensMainGalleryImageUrl, getDefaultContactLensMainImageIndex, getGalleryImageUrlFromList, parseProductImagesArray } from '../../utils/productImage'
import { getShopProductBrandLabel } from '../../utils/productDisplayName'
import { contactLensColorDisplayLabel, normalizeHexKey } from '../../utils/contactLensColorDisplay'
import { isOutOfStock } from '../../utils/stock'
import ProductCheckout from '../../components/shop/ProductCheckout'
import ProductCard from '../../components/products/ProductCard'
import VirtualTryOnModal from '../../components/home/VirtualTryOnModal'
import { useAuth } from '../../context/AuthContext'
import {
    getContactLensFormConfig,
    getAstigmatismConfigsForProduct,
    getSphericalConfigsForProduct,
    addContactLensToCart,
    getContactLensOptions,
    getUnitPriceAndImages,
    normalizeLensFieldToStrings,
    getEmbeddedContactLensConfigsFromProduct,
    resolveContactLensSubSubCategoryId,
    type ContactLensFormConfig,
    type SphericalConfig,
    type AstigmatismConfig,
    type ContactLensCheckoutRequest
} from '../../services/contactLensFormsService'
import { getGiftsByProduct, type ProductGift } from '../../services/productGiftsService'
import {
    flashDiscountBadgeLabel,
    isFlashOfferCurrentlyActive,
    normalizeFlashDiscountType
} from '../../utils/flashOfferDisplay'
import { savePendingCartAction } from '../../utils/pendingCartAfterLogin'
import {
    getEyeHygieneOptions,
    getSizeVolumeVariants,
    type EyeHygieneOptions,
    type SizeVolumeVariant
} from '../../services/eyeHygieneFormsService'

function sortOptometricStringList(values: string[]): string[] {
    return Array.from(new Set(values.filter((v) => v !== ''))).sort((a, b) => {
        const numA = parseFloat(a)
        const numB = parseFloat(b)
        if (!isNaN(numA) && !isNaN(numB)) return numA - numB
        return a.localeCompare(b)
    })
}

/** Parse bridge_widths / temple_lengths / frame_widths which may arrive as array or comma-separated string. */
function parseMmValues(raw: any): string[] {
  if (raw == null) return []
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map(String).map((v) => v.trim()).filter(Boolean)))
  }
  const s = String(raw).trim()
  if (s === '') return []
  return Array.from(new Set(s.split(/[,\s]+/).map((v) => v.trim()).filter(Boolean)))
}

type PerEyeLensField = 'bc' | 'dia' | 'pwr'

function lensFieldKey(eye: 'right' | 'left', field: PerEyeLensField): string {
    if (eye === 'right') {
        if (field === 'bc') return 'right_base_curve'
        if (field === 'dia') return 'right_diameter'
        return 'right_power'
    }
    if (field === 'bc') return 'left_base_curve'
    if (field === 'dia') return 'left_diameter'
    return 'left_power'
}

/** Right/left dropdowns: only that eye's arrays from the selected config, then union per-eye across configs; optional aggregated API fallback for BC/DIA */
function collectPerEyeLensOptions(
    formType: 'spherical' | 'astigmatism',
    eye: 'right' | 'left',
    field: PerEyeLensField,
    selectedSpherical: SphericalConfig | null,
    selectedAstigmatism: AstigmatismConfig | null,
    sphericalConfigs: SphericalConfig[],
    astigmatismConfigs: AstigmatismConfig[],
    aggregatedFallback: string[]
): string[] {
    const key = lensFieldKey(eye, field)
    const selected = formType === 'astigmatism' ? selectedAstigmatism : selectedSpherical
    const list = formType === 'astigmatism' ? astigmatismConfigs : sphericalConfigs

    if (selected) {
        const fromSel = normalizeLensFieldToStrings((selected as Record<string, unknown>)[key])
        if (fromSel.length) return sortOptometricStringList(fromSel)
    }
    const acc = new Set<string>()
    list.forEach((cfg) => {
        normalizeLensFieldToStrings((cfg as Record<string, unknown>)[key]).forEach((v) => acc.add(v))
    })
    if (acc.size) return sortOptometricStringList(Array.from(acc))
    if (aggregatedFallback.length) return sortOptometricStringList(aggregatedFallback)
    return []
}

function parseOptionalProductMoney(value: unknown): number | null {
    if (value == null || value === '') return null
    const n = Number(value)
    return Number.isFinite(n) ? n : null
}

function stringValue(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function isHexColorValue(value: string | null): boolean {
    return value ? /^#(?:[0-9a-f]{3}){1,2}$/i.test(value) : false
}

/** Normalize hex / names so `#4A3728` matches `4a3728` and URL `color` values. */
function contactLensColorMatchKey(value: unknown): string {
    const s = String(value ?? '')
        .trim()
        .toLowerCase()
    return s.startsWith('#') ? s.slice(1) : s
}

function contactLensColorEntryMatches(selected: string | null | undefined, entry: Record<string, unknown>): boolean {
    if (!selected) return false
    const k = contactLensColorMatchKey(selected)
    for (const f of ['value', 'hexCode', 'hex_code', 'name', 'color'] as const) {
        const v = entry[f]
        if (v == null || String(v).trim() === '') continue
        if (contactLensColorMatchKey(v) === k) return true
    }
    return false
}

/** Merge parsed numeric prices from API unit_prices (values may be strings). */
function mergeUnitPricesRecord(target: Record<string, number>, source: Record<string, unknown> | null | undefined) {
    if (!source || typeof source !== 'object') return
    for (const [k, v] of Object.entries(source)) {
        const n = parseOptionalProductMoney(v)
        if (n != null) target[k] = n
    }
}

function mergeUnitImagesRecord(
    target: Record<string, string[]>,
    source: Record<string, unknown> | null | undefined
) {
    if (!source || typeof source !== 'object') return
    for (const [k, v] of Object.entries(source)) {
        if (typeof v === 'string' && v.trim()) {
            target[k] = [v.trim()]
            continue
        }
        if (!Array.isArray(v)) continue
        const urls = v.filter((u): u is string => typeof u === 'string' && u.trim() !== '')
        if (urls.length > 0) target[k] = urls
    }
}

/** When API lists explicit pack sizes, hide orphan price/image keys (removed packs). */
function prunePackMapsToAvailableUnits(
    availableUnits: number[],
    allUnitPrices: Record<string, number>,
    allUnitImages: Record<string, string[]>
): { allUnitPrices: Record<string, number>; allUnitImages: Record<string, string[]> } {
    if (!availableUnits.length) {
        return { allUnitPrices, allUnitImages }
    }
    const allowed = new Set(availableUnits.map(String))
    const prices: Record<string, number> = {}
    const images: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(allUnitPrices)) {
        if (allowed.has(String(k))) prices[k] = v
    }
    for (const [k, v] of Object.entries(allUnitImages)) {
        if (allowed.has(String(k))) images[k] = v
    }
    return { allUnitPrices: prices, allUnitImages: images }
}

function normalizePackUnitKey(value: unknown): string {
    return String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '')
        .replace(/packs?$/i, '')
}

/** Pack-size hero images from config JSON (keys are string units, e.g. "30", "90"). */
function getUnitImagesFromConfig(
    config: SphericalConfig | AstigmatismConfig | null,
    unit: number | string | null
): string[] {
    if (!config || unit == null) return []
    const raw = (config as Record<string, unknown>).unit_images as Record<string, unknown> | undefined
    if (!raw || typeof raw !== 'object') return []

    const pickUrls = (entry: unknown): string[] => {
        if (typeof entry === 'string' && entry.trim()) return [entry.trim()]
        if (!Array.isArray(entry)) return []
        return entry.filter((u): u is string => typeof u === 'string' && u.trim() !== '')
    }

    const direct = pickUrls(raw[String(unit)])
    if (direct.length > 0) return direct

    const target = normalizePackUnitKey(unit)
    for (const [key, entry] of Object.entries(raw)) {
        if (normalizePackUnitKey(key) === target) {
            const urls = pickUrls(entry)
            if (urls.length > 0) return urls
        }
    }
    return []
}

/**
 * Pack sizes and merged prices for contact lens UI (must stay in sync with "Choose Pack Size"
 * and with auto-selection of selectedUnit).
 */
function resolveContactLensPackUnits(
    currentConfig: SphericalConfig | AstigmatismConfig | null,
    allConfigs: (SphericalConfig | AstigmatismConfig)[]
): {
    availableUnits: number[]
    allUnitPrices: Record<string, number>
    allUnitImages: Record<string, string[]>
} {
    let availableUnits: number[] = []
    const allUnitPrices: Record<string, number> = {}
    const allUnitImages: Record<string, string[]> = {}

    if (currentConfig) {
        const configAvailableUnits = (currentConfig as Record<string, unknown>).available_units
        if (configAvailableUnits && Array.isArray(configAvailableUnits) && configAvailableUnits.length > 0) {
            availableUnits = configAvailableUnits
                .filter((u: unknown) => u != null && u !== '' && !isNaN(Number(u)))
                .map((u: unknown) => Number(u))
                .filter((n: number) => !isNaN(n) && n > 0)
        }
        const configUnitPrices = (currentConfig as Record<string, unknown>).unit_prices as Record<string, unknown> | undefined
        mergeUnitPricesRecord(allUnitPrices, configUnitPrices)
        const configUnitImages = (currentConfig as Record<string, unknown>).unit_images as
            | Record<string, unknown>
            | undefined
        mergeUnitImagesRecord(allUnitImages, configUnitImages)

        if (availableUnits.length === 0 && Object.keys(allUnitPrices).length > 0) {
            availableUnits = Object.keys(allUnitPrices)
                .map((k) => Number(k))
                .filter((n) => !isNaN(n) && n > 0)
        }
        if (availableUnits.length === 0 && Object.keys(allUnitImages).length > 0) {
            availableUnits = Object.keys(allUnitImages)
                .map((k) => Number(k))
                .filter((n) => !isNaN(n) && n > 0)
        }
    }

    if (availableUnits.length === 0 && allConfigs && allConfigs.length > 0) {
        for (const config of allConfigs) {
            const cau = (config as Record<string, unknown>).available_units
            if (cau && Array.isArray(cau) && cau.length > 0) {
                const units = cau
                    .filter((u: unknown) => u != null && u !== '' && !isNaN(Number(u)))
                    .map((u: unknown) => Number(u))
                    .filter((n: number) => !isNaN(n) && n > 0)
                availableUnits = [...new Set([...availableUnits, ...units])]
            }
            const cup = (config as Record<string, unknown>).unit_prices as Record<string, unknown> | undefined
            mergeUnitPricesRecord(allUnitPrices, cup)
            const cui = (config as Record<string, unknown>).unit_images as Record<string, unknown> | undefined
            mergeUnitImagesRecord(allUnitImages, cui)
        }
        if (availableUnits.length === 0 && Object.keys(allUnitPrices).length > 0) {
            availableUnits = Object.keys(allUnitPrices)
                .map((k) => Number(k))
                .filter((n) => !isNaN(n) && n > 0)
        }
        if (availableUnits.length === 0 && Object.keys(allUnitImages).length > 0) {
            availableUnits = Object.keys(allUnitImages)
                .map((k) => Number(k))
                .filter((n) => !isNaN(n) && n > 0)
        }
    }

    availableUnits = [...new Set(availableUnits)].sort((a, b) => a - b)

    const pruned = prunePackMapsToAvailableUnits(availableUnits, allUnitPrices, allUnitImages)
    return {
        availableUnits,
        allUnitPrices: pruned.allUnitPrices,
        allUnitImages: pruned.allUnitImages,
    }
}

const ProductDetail = () => {
    const { t } = useTranslation()
    const { slug } = useParams<{ slug: string }>()
    const navigate = useNavigate()
    const location = useLocation()
    const { addToCart, syncCart } = useCart()
    const { isAuthenticated } = useAuth()
    const [product, setProduct] = useState<Product | null>(null)
    const [relatedProducts, setRelatedProducts] = useState<Product[]>([])
    const [loading, setLoading] = useState(true)
    const [selectedImageIndex, setSelectedImageIndex] = useState(0)
    const [selectedColor, setSelectedColor] = useState<string | null>(null) // For color_images support
    const [quantity] = useState(1)
    const [accessoryQuantity, setAccessoryQuantity] = useState(1)
    const [showCheckout, setShowCheckout] = useState(false)
    const [isManuallySelectingImage, setIsManuallySelectingImage] = useState(false) // Track manual image selection
    const [showTryOn, setShowTryOn] = useState(false)
    const [showDescription, setShowDescription] = useState(false)
    const [showSpecsDescription, setShowSpecsDescription] = useState(false)
    const [selectedFrameMaterial, setSelectedFrameMaterial] = useState<string>('') // Single selection
    const [selectedLensType, setSelectedLensType] = useState<'distance_vision' | 'near_vision' | 'progressive' | ''>('') // Proper lens type enum
    const [selectedLensColor, setSelectedLensColor] = useState<string>('')
    const [productGifts, setProductGifts] = useState<ProductGift[]>([])
    const lastProductIdRef = useRef<number | null>(null)
    const formInitializedRef = useRef<number | null>(null)

    // MM Caliber State - using product's mm_calibers data directly
    const [productCalibers, setProductCalibers] = useState<MMCaliber[]>([])
    const [selectedCaliber, setSelectedCaliber] = useState<MMCaliber | null>(null)
    // Frame measurements (Calibro / Ponte / Asta) — from frameSizes + mm calibers
    const [selectedCalibro, setSelectedCalibro] = useState<string>('')
    const [selectedPonte, setSelectedPonte] = useState<string>('')
    const [selectedAsta, setSelectedAsta] = useState<string>('')
    // Available ponte and asta options for the currently selected caliber
    const [ponteOptions, setPonteOptions] = useState<string[]>([])
    const [astaOptions, setAstaOptions] = useState<string[]>([])
    const [showMeasurementGuide, setShowMeasurementGuide] = useState(false)
    const [hasOpenedMeasurementGuide, setHasOpenedMeasurementGuide] = useState(() => {
        if (typeof window === 'undefined') return false
        return window.localStorage.getItem('optyshop_measurement_guide_seen') === 'true'
    })

    const openMeasurementGuide = () => {
        setShowMeasurementGuide(true)
        setHasOpenedMeasurementGuide(true)
        window.localStorage.setItem('optyshop_measurement_guide_seen', 'true')
    }

    // Eye Hygiene Variants State
    const [productEyeHygieneVariants, setProductEyeHygieneVariants] = useState<EyeHygieneVariant[]>([])
    const [selectedEyeHygieneVariant, setSelectedEyeHygieneVariant] = useState<EyeHygieneVariant | null>(null)

    // Contact Lens Forms API Integration State
    const [contactLensFormConfig, setContactLensFormConfig] = useState<ContactLensFormConfig | null>(null)
    // Separate state for spherical power values (from spherical configs, not astigmatism dropdown API)
    const [sphericalPowerValues, setSphericalPowerValues] = useState<string[]>([])

    // Fetch product gifts
    useEffect(() => {
        if (product?.id) {
            getGiftsByProduct(product.id).then(gifts => {
                setProductGifts(gifts)
            })
        }
    }, [product?.id])

    // Load product calibers from product data
    useEffect(() => {
        if (product?.id) {
            const p = product as any
            console.log('[ProductDetail] Loading calibers for product:', p.id, p.name)
            console.log('[ProductDetail] Product mm_calibers:', p.mm_calibers)
            
            // Use mm_calibers from product data directly
            if (p.mm_calibers) {
                let calibersData = [];
                
                // Parse mm_calibers if it's a string, otherwise use as-is
                try {
                    if (typeof p.mm_calibers === 'string') {
                        calibersData = JSON.parse(p.mm_calibers);
                    } else if (Array.isArray(p.mm_calibers)) {
                        calibersData = p.mm_calibers;
                    }
                } catch (error) {
                    console.error('[ProductDetail] Error parsing mm_calibers:', error);
                    calibersData = [];
                }
                
                if (calibersData.length > 0) {
                    // Calibers are size options (Calibro/Ponte/Asta) — they never carry their own image.
                    const calibers = calibersData.map((caliber: any) => ({
                        id: caliber.id,
                        dimension: caliber.dimension || 'calibro',
                        mm: caliber.mm ?? caliber.lens_width ?? caliber.value,
                        lens_width: caliber.lens_width ?? (caliber.dimension === 'calibro' || !caliber.dimension ? caliber.mm : null),
                        bridge_width: caliber.bridge_width ?? caliber.ponte ?? null,
                        temple_length: caliber.temple_length ?? caliber.asta ?? null,
                        frame_width: caliber.frame_width ?? null,
                        // Multiple linked ponte/asta/frame_width values for this caliber (array or comma-string)
                        bridge_widths: parseMmValues(caliber.bridge_widths ?? caliber.bridge_width),
                        temple_lengths: parseMmValues(caliber.temple_lengths ?? caliber.temple_length),
                        frame_widths: parseMmValues(caliber.frame_widths ?? caliber.frame_width),
                        price: caliber.price,
                        stock_quantity: caliber.stock_quantity,
                        is_active: caliber.is_active !== false
                    }));
                
                console.log('[ProductDetail] Product calibers loaded from product data:', calibers.length, calibers)
                
                // Set the calibers in state
                setProductCalibers(calibers)
                
                // Don't auto-select first caliber - let user see product image first
                // User can manually select caliber when they want to see caliber-specific options
                console.log('[ProductDetail] Product calibers loaded:', calibers.length)
                }
            } else {
                console.log('[ProductDetail] No valid calibers data found, trying API fallback')
                // Fallback: try to fetch from API if product doesn't have mm_calibers
                getProductCalibers(product.id).then(calibers => {
                    if (calibers) {
                        setProductCalibers(calibers)
                        // Don't auto-select first caliber here either
                        console.log('[ProductDetail] Product calibers loaded from API fallback:', calibers.length)
                    } else {
                        console.log('[ProductDetail] No calibers found from API fallback')
                    }
                }).catch(error => {
                    console.error('[ProductDetail] Error fetching calibers:', error)
                })
            }
        } else {
            setProductCalibers([])
            setSelectedCaliber(null)
        }
        setSelectedCalibro('')
        setSelectedPonte('')
        setSelectedAsta('')
    }, [product?.id, product?.mm_calibers])

    // Fetch named eye-hygiene variants only when product has no size/volume matrix
    useEffect(() => {
        if (product?.id) {
            const p = product as any
            const embeddedSizeVolume = (p.sizeVolumeVariants || p.size_volume_variants || []).filter(
                (v: { size_volume?: string }) => v && v.size_volume
            )
            if (embeddedSizeVolume.length > 0) {
                setProductEyeHygieneVariants([])
                setSelectedEyeHygieneVariant(null)
                return
            }

            getProductEyeHygieneVariants(product.id).then(variants => {
                if (variants && variants.length > 0) {
                    // Process variants to handle blob URLs and problematic images
                    const processedVariants = variants.map((variant, index) => {
                        if (import.meta.env.DEV) {
                            console.log(`[ProductDetail] Processing eye hygiene variant ${index}:`, {
                                id: variant.id,
                                name: variant.name,
                                image_url: variant.image_url,
                                image: variant.image,
                                is_blob: variant.image_url?.startsWith('blob:'),
                                is_3d_glasses: variant.image_url?.includes('3d-glasses.png')
                            });
                        }
                        
                        // Create a processed variant with proper image handling
                        const processedVariant = { ...variant };
                        
                        // Handle blob URLs and problematic images
                        if (!variant.image_url || variant.image_url.startsWith('blob:') || variant.image_url.includes('3d-glasses.png')) {
                            // Use fallback image strategy for eye hygiene variants
                            let fallbackImage = `/assets/images/frame${(index % 5) + 1}.png`;
                            
                            // Check if we can use size_volume-specific eye hygiene images
                            if (variant.size_volume) {
                                const sizeVolume = variant.size_volume.toLowerCase();
                                if (sizeVolume.includes('5ml')) {
                                    fallbackImage = '/assets/images/eye-hygiene-5ml.png';
                                } else if (sizeVolume.includes('10ml')) {
                                    fallbackImage = '/assets/images/eye-hygiene-10ml.png';
                                } else if (sizeVolume.includes('30ml')) {
                                    fallbackImage = '/assets/images/eye-hygiene-30ml.png';
                                }
                            }
                            
                            processedVariant.image_url = fallbackImage;
                            if (import.meta.env.DEV) {
                                console.log(`[ProductDetail] Set fallback image for variant ${variant.name}:`, fallbackImage);
                            }
                        }
                        
                        return processedVariant;
                    });
                    
                    setProductEyeHygieneVariants(processedVariants)
                    // Auto-select first variant if none selected and variants are available
                    if (!selectedEyeHygieneVariant && processedVariants.length > 0) {
                        setSelectedEyeHygieneVariant(processedVariants[0])
                    }
                    if (import.meta.env.DEV) {
                        console.log('[ProductDetail] Product eye hygiene variants loaded and processed:', processedVariants.length)
                    }
                } else {
                    // No variants available - this is normal for most products
                    if (import.meta.env.DEV) {
                        console.log(`[ProductDetail] No eye hygiene variants available for product ${product.id} - this is normal`)
                    }
                    setProductEyeHygieneVariants([])
                    setSelectedEyeHygieneVariant(null)
                }
            }).catch(error => {
                // Handle errors quietly - most products don't have variants
                if (import.meta.env.DEV) {
                    console.warn(`[ProductDetail] Could not load eye hygiene variants for product ${product.id} - using fallback:`, error)
                }
                setProductEyeHygieneVariants([])
                setSelectedEyeHygieneVariant(null)
            })
        } else {
            setProductEyeHygieneVariants([])
            setSelectedEyeHygieneVariant(null)
        }
    }, [product?.id])

    // Sync checkout modal state with URL
    useEffect(() => {
        const searchParams = new URLSearchParams(location.search)
        const action = searchParams.get('action')
        if (action === 'checkout') {
            setShowCheckout(true)
        } else {
            setShowCheckout(false)
        }
    }, [location.search])

    // Contact Lens Form Data State (if not already defined elsewhere)
    interface ContactLensFormData {
        right_qty: number
        right_base_curve: string
        right_diameter: string
        right_power: string
        right_cylinder?: string
        right_axis?: string
        left_qty: number
        left_base_curve: string
        left_diameter: string
        left_power: string
        left_cylinder?: string
        left_axis?: string
        unit: string
    }


    const [contactLensFormData, setContactLensFormData] = useState<ContactLensFormData>({
        right_qty: 0,
        right_base_curve: '00.00',
        right_diameter: '00.00',
        right_power: '00.00',
        left_qty: 0,
        left_base_curve: '00.00',
        left_diameter: '00.00',
        left_power: '00.00',
        unit: 'unit'
    })
    const [contactLensErrors, setContactLensErrors] = useState<Record<string, string>>({})
    const [rightEyeEnabled, setRightEyeEnabled] = useState(true)
    const [leftEyeEnabled, setLeftEyeEnabled] = useState(true)
    const [contactLensLoading, setContactLensLoading] = useState(false)
    /** Prevents double-submit before React state updates (duplicate checkout → wrong quantity). */
    const contactLensCheckoutLockRef = useRef(false)
    const standardAddToCartLockRef = useRef(false)
    const [selectedConfig, setSelectedConfig] = useState<SphericalConfig | null>(null)
    const [sphericalConfigs, setSphericalConfigs] = useState<SphericalConfig[]>([])
    const [astigmatismConfigs, setAstigmatismConfigs] = useState<AstigmatismConfig[]>([])
    const [selectedAstigmatismConfig, setSelectedAstigmatismConfig] = useState<AstigmatismConfig | null>(null)
    const [subSubcategoryOptions, setSubSubcategoryOptions] = useState<any>(null)

    // Unit-based pricing and images state (independent from qty)
    const [selectedUnit, setSelectedUnit] = useState<number | null>(null) // Selected unit (pack size), e.g., 10, 20, 30
    const [unitPrice, setUnitPrice] = useState<number | null>(null)
    const [unitImages, setUnitImages] = useState<string[]>([])
    const [loadingUnitData, setLoadingUnitData] = useState(false)

    // Eye Hygiene Form Data State (legacy - for backward compatibility with products without variants)
    interface EyeHygieneFormData {
        size_volume: string
        pack_type: string
        quantity: number
    }
    const [eyeHygieneFormData, setEyeHygieneFormData] = useState<EyeHygieneFormData>({
        size_volume: '',
        pack_type: '',
        quantity: 1
    })
    const [eyeHygieneOptions, setEyeHygieneOptions] = useState<{
        size_volume: string[]
        pack_type: string[]
    }>({
        size_volume: [],
        pack_type: []
    })


    // Check if product is a contact lens

    // Fetched variants from API
    const [fetchedVariants, setFetchedVariants] = useState<SizeVolumeVariant[]>([])
    const [variantsLoading, setVariantsLoading] = useState(false)

    // Size/Volume Variant Selection State (for products with sizeVolumeVariants from API)
    const [selectedSizeVolumeVariant, setSelectedSizeVolumeVariant] = useState<{
        id: number;
        size_volume: string;
        pack_type?: string | null;
        price: number;
        compare_at_price?: number | null;
        stock_quantity: number;
        stock_status?: 'in_stock' | 'out_of_stock' | 'backorder';
        expiry_date?: string | null;
        image_url?: string | null; // New field for variant image URL
        is_active: boolean;
        sort_order: number;
    } | null>(null)
    
    // Quantity state for variant-based products
    const [variantQuantity, setVariantQuantity] = useState(1)
    /** Always-current qty for add-to-cart (avoids stale closure if user changes qty then clicks quickly). */
    const variantQuantityRef = useRef(1)
    useEffect(() => {
        variantQuantityRef.current = variantQuantity
    }, [variantQuantity])

    // MM Caliber State (for frames/glasses) - using fetched calibers as fallback

    // Get selected color variant - supports both 'colors' array (preferred) and 'color_images' array (fallback)
    const selectedColorVariant = useMemo(() => {
        if (!product || !selectedColor) return null

        const p = product as any

        // First try to find in 'colors' array (preferred format from API)
        if (p.colors && Array.isArray(p.colors)) {
            const colorData = p.colors.find((c: any) => contactLensColorEntryMatches(selectedColor, c as Record<string, unknown>))
            if (colorData) return colorData
        }

        // Fallback to 'color_images' array
        if (product.color_images) {
            return product.color_images.find((ci: any) => contactLensColorEntryMatches(selectedColor, ci as Record<string, unknown>)) || null
        }

        return null
    }, [product, selectedColor])

    const selectedProductColorLabel = useMemo(() => {
        if (!product) return null

        const variant = selectedColorVariant as Record<string, unknown> | null
        const hexHint = normalizeHexKey(
            stringValue(variant?.hexCode) ||
                stringValue(variant?.hex_code) ||
                stringValue(variant?.value)
        )
        const rawVariantLabel = variant
            ? stringValue(variant.display_name) ||
              stringValue(variant.displayName) ||
              stringValue(variant.name) ||
              stringValue(variant.color) ||
              (!isHexColorValue(stringValue(variant.value)) ? stringValue(variant.value) : null) ||
              (!isHexColorValue(stringValue(variant.hexCode)) ? stringValue(variant.hexCode) : null)
            : null
        const variantLabel =
            variant && (rawVariantLabel || hexHint)
                ? contactLensColorDisplayLabel(rawVariantLabel, hexHint)
                : null

        if (variantLabel) return variantLabel

        const selectedLabel = stringValue(selectedColor)
        if (selectedLabel) return contactLensColorDisplayLabel(selectedLabel, normalizeHexKey(selectedLabel))

        const p = product as any
        return stringValue(p.color) ||
            stringValue(p.frame_color) ||
            (p.color_images && p.color_images.length > 0 ? stringValue(p.color_images[0].name || p.color_images[0].color) : null) ||
            (p.colors && p.colors.length > 0 ? stringValue(p.colors[0].display_name || p.colors[0].name || p.colors[0].color || p.colors[0].value) : null)
    }, [product, selectedColor, selectedColorVariant])

    const lensColorOptions = useMemo(() => {
        if (!product) return [] as string[]
        const p = product as any

        const normalize = (value: unknown): string[] => {
            if (!value) return []
            if (Array.isArray(value)) {
                return value
                    .map((v) => {
                        if (typeof v === 'string') return v
                        if (v && typeof v === 'object') {
                            const obj = v as Record<string, unknown>
                            return String(obj.name || obj.color || obj.value || '').trim()
                        }
                        return ''
                    })
                    .filter(Boolean)
            }
            if (typeof value === 'string') {
                const trimmed = value.trim()
                if (!trimmed) return []
                if (trimmed.startsWith('[')) {
                    try {
                        return normalize(JSON.parse(trimmed))
                    } catch {
                        // fall through to comma-separated parsing
                    }
                }
                return trimmed.split(',').map((x) => x.trim()).filter(Boolean)
            }
            return []
        }

        const options = [
            ...normalize(p.lens_colors),
            ...normalize(p.lensColors),
            ...normalize(p.available_lens_colors),
            ...normalize(p.availableLensColors),
            ...normalize(p.prescription_sun_colors),
            ...normalize(p.photochromic_colors),
            ...normalize(p.lens_color),
            ...normalize(p.lensColor),
        ]

        return Array.from(new Set(options.map((x) => x.toLowerCase()))).map((lower) => {
            const original = options.find((x) => x.toLowerCase() === lower)
            return original || lower
        })
    }, [product])

    useEffect(() => {
        if (!lensColorOptions.length) {
            setSelectedLensColor('')
            return
        }
        setSelectedLensColor((prev) => {
            if (prev && lensColorOptions.some((c) => c.toLowerCase() === prev.toLowerCase())) {
                return prev
            }
            return lensColorOptions[0]
        })
    }, [lensColorOptions])

    // Price calculation - uses variant price if size/volume variant, eye hygiene variant, or color is selected
    // Priority: eye hygiene variant > size/volume variant > color variant > product price
    const { displayPrice, originalPrice, hasValidSale } = useMemo(() => {
        if (!product) return { displayPrice: 0, originalPrice: null, hasValidSale: false }

        // Priority 1: Use eye hygiene variant price if selected
        let basePrice = Number(product.price || 0)
        if (selectedEyeHygieneVariant) {
            basePrice = Number(selectedEyeHygieneVariant.price || 0)
        } else if (selectedSizeVolumeVariant) {
            // Priority 2: Use size/volume variant price if selected
            basePrice = Number(selectedSizeVolumeVariant.price || 0)
        } else if (selectedColorVariant) {
            // Priority 3: Use color variant price if selected
            const variantPrice = (selectedColorVariant as any).price
            if (variantPrice !== undefined && variantPrice !== null) {
                basePrice = Number(variantPrice)
            }
        }

        // Apply caliber price adjustment if selected
        if (selectedCaliber && selectedCaliber.price) {
            basePrice += Number(selectedCaliber.price)
        }

        // For variants, use compare_at_price if available for sale display
        let salePrice: number | null = null
        if (selectedEyeHygieneVariant && (selectedEyeHygieneVariant as any).compare_at_price) {
            salePrice = Number((selectedEyeHygieneVariant as any).compare_at_price)
            // Apply caliber price adjustment to sale price as well
            if (selectedCaliber && selectedCaliber.price) {
                salePrice += Number(selectedCaliber.price)
            }
        } else if (selectedSizeVolumeVariant && selectedSizeVolumeVariant.compare_at_price) {
            salePrice = Number(selectedSizeVolumeVariant.compare_at_price)
            // Apply caliber price adjustment to sale price as well
            if (selectedCaliber && selectedCaliber.price) {
                salePrice += Number(selectedCaliber.price)
            }
        } else {
            salePrice = product.sale_price ? Number(product.sale_price) : null
            // Apply caliber price adjustment to sale price as well
            if (salePrice && selectedCaliber && selectedCaliber.price) {
                salePrice += Number(selectedCaliber.price)
            }
        }

        const isValidSale = !!(salePrice && salePrice < basePrice)
        let displayPrice = isValidSale ? (salePrice as number) : basePrice
        let originalPrice = isValidSale ? basePrice : null
        let hasValidSale = isValidSale

        // API may return discounted `price` with MSRP in compare_at_price / original_price (e.g. flash promos).
        if (!hasValidSale && product) {
            const p = product as Product
            let listCandidate: number | null = null
            if (!selectedEyeHygieneVariant && !selectedSizeVolumeVariant) {
                if (selectedColorVariant) {
                    listCandidate = parseOptionalProductMoney((selectedColorVariant as { compare_at_price?: unknown }).compare_at_price)
                }
                if (listCandidate == null) {
                    const c = parseOptionalProductMoney(p.compare_at_price)
                    const o = parseOptionalProductMoney(p.original_price)
                    if (c != null && o != null) listCandidate = Math.max(c, o)
                    else listCandidate = c ?? o
                }
            }
            if (listCandidate != null && listCandidate > displayPrice + 1e-9) {
                originalPrice = listCandidate
                hasValidSale = true
            }
        }

        return {
            displayPrice,
            originalPrice,
            hasValidSale
        }
    }, [product, selectedColorVariant, selectedSizeVolumeVariant, selectedEyeHygieneVariant, selectedCaliber])

    const pdpFlashOffer = product?.flash_offer
    const pdpFlashActive = isFlashOfferCurrentlyActive(pdpFlashOffer ?? null)
    const pdpFlashBadgeLabel =
        pdpFlashOffer && pdpFlashActive
            ? flashDiscountBadgeLabel(pdpFlashOffer, t('shop.flashFreeShipping', 'Free shipping'))
            : null

    const productBrandEyebrow = getShopProductBrandLabel(product)

    // Helper variables for backward compatibility with legacy JSX sections
    const regularPriceNum = originalPrice || displayPrice
    const salePriceNum = hasValidSale ? displayPrice : null

    const isAccessory = useMemo(() => {
        if (!product) return false
        const p = product as any
        const type = String(p.product_type || '').toLowerCase()
        const slug = String(product.category?.slug || '').toLowerCase()
        const name = String(product.category?.name || '').toLowerCase()
        return (
            type === 'accessory' ||
            slug === 'accessori' ||
            slug.includes('accessori') ||
            name.includes('accessori') ||
            name.includes('accessor')
        )
    }, [product])

    // Check if product is eye hygiene (check category, subcategory, product_type, and variants)
    const isEyeHygiene = useMemo(() => {
        if (!product || isAccessory) return false
        const p = product as any
        const categorySlug = product.category?.slug || ''
        const categoryName = product.category?.name || ''
        const subCategorySlug = p.subCategory?.slug || p.sub_category?.slug || ''
        const subCategoryName = p.subCategory?.name || p.sub_category?.name || ''

        // Check product_type
        const isEyeHygieneType = p.product_type === 'eye_hygiene'

        // Check if category or subcategory contains "eye hygiene" or "hygiene"
        const categoryMatch = categorySlug.toLowerCase().includes('eye-hygiene') ||
            categorySlug.toLowerCase().includes('hygiene') ||
            categoryName.toLowerCase().includes('eye hygiene') ||
            categoryName.toLowerCase().includes('hygiene')

        const subCategoryMatch = subCategorySlug.toLowerCase().includes('eye-hygiene') ||
            subCategorySlug.toLowerCase().includes('hygiene') ||
            subCategoryName.toLowerCase().includes('eye hygiene') ||
            subCategoryName.toLowerCase().includes('hygiene')

        // Check if product has Eye Hygiene fields
        const hasEyeHygieneFields = !!(p.size_volume || p.pack_type || p.expiry_date)

        // Check if product has sizeVolumeVariants (indicates it's an eye hygiene product)
        const hasVariants = p.sizeVolumeVariants && Array.isArray(p.sizeVolumeVariants) && p.sizeVolumeVariants.length > 0

        const result = isEyeHygieneType || categoryMatch || subCategoryMatch || hasEyeHygieneFields || hasVariants
        
        if (import.meta.env.DEV) {
            console.log('[ProductDetail] isEyeHygiene calculation:', {
                product_type: p.product_type,
                categorySlug,
                categoryName,
                isEyeHygieneType,
                categoryMatch,
                subCategoryMatch,
                hasEyeHygieneFields,
                hasVariants,
                result
            })
        }

        return result
    }, [product, isAccessory])

    const isContactLens = useMemo(() => {
        if (!product) return false
        const p = product as any
        const categorySlug = product.category?.slug || ''
        const categoryName = product.category?.name || ''
        const result = categorySlug.toLowerCase().includes('contact') ||
            categoryName.toLowerCase().includes('contact') ||
            categorySlug.toLowerCase().includes('lens') ||
            (p.contact_lens_type && p.contact_lens_type.length > 0)
            
        if (import.meta.env.DEV) {
            console.log('[ProductDetail] isContactLens calculation:', {
                product_type: p.product_type,
                categorySlug,
                categoryName,
                contact_lens_type: p.contact_lens_type,
                result
            })
        }
        
        return result
    }, [product])

    const sizeGuide = useMemo(() => {
        const productType = String((product as any)?.product_type || '').toLowerCase()
        const isSunglasses = productType === 'sunglasses' || productType === 'sun-glasses'
        return {
            title: isSunglasses ? 'Misure degli occhiali da sole' : 'Misure della montatura',
            image: isSunglasses
                ? '/assets/images/size-guide-sunglasses-it.png'
                : '/assets/images/size-guide-eyeglasses-it.png',
            alt: isSunglasses
                ? 'Guida italiana alle misure degli occhiali da sole: larghezza lente, ponte e lunghezza asta'
                : 'Guida italiana alle misure della montatura: larghezza lente, ponte e lunghezza asta',
        }
    }, [product])

    const contactLensColorOptions = useMemo(() => {
        if (!product || !isContactLens) return [] as Array<{ value: string; label: string }>
        const p = product as any
        const raw =
            p.colors && Array.isArray(p.colors) && p.colors.length > 0
                ? p.colors
                : product.color_images && product.color_images.length > 0
                  ? product.color_images.map((ci: any) => ({
                        name: ci.name || ci.color,
                        display_name: ci.display_name || ci.name || ci.color,
                        value: ci.value || ci.hexCode || ci.color,
                        hexCode: ci.hexCode || '#E5E5E5',
                    }))
                  : []
        return raw
            .map((color: any) => {
                const colorValue = String(color.value || color.hexCode || color.color || color.name || '').trim()
                const hexRaw = typeof color.hexCode === 'string' ? color.hexCode.trim() : ''
                const hex =
                    hexRaw && /^#[0-9a-f]{3,8}$/i.test(hexRaw)
                        ? hexRaw.startsWith('#')
                            ? hexRaw
                            : `#${hexRaw}`
                        : undefined
                const rawLabel = String(color.display_name || color.name || color.color || '').trim()
                const label = contactLensColorDisplayLabel(rawLabel || null, hex ?? normalizeHexKey(colorValue))
                return { value: colorValue, label }
            })
            .filter((x: { value: string; label: string }) => x.value.length > 0)
    }, [product, isContactLens])

    // Independent measurement options from mm_calibers (by dimension) + frameSizes fallback
    const frameMeasurementOptions = useMemo(() => {
        const p = product as any
        const frames: any[] = Array.isArray(p?.frameSizes) ? p.frameSizes : []
        const mmRows = (productCalibers || []).filter((c: any) => c.is_active !== false)
        const dimOf = (c: any) => String(c.dimension || 'calibro').toLowerCase()
        const uniq = (vals: Array<string | number | null | undefined>) =>
            Array.from(
                new Set(
                    vals
                        .map((v) => (v == null || v === '' ? '' : String(v).trim()))
                        .filter(Boolean)
                )
            ).sort((a, b) => {
                const na = Number(a)
                const nb = Number(b)
                if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
                return a.localeCompare(b)
            })

        const fromDim = (dim: string) =>
            mmRows.filter((c: any) => dimOf(c) === dim).map((c: any) => c.mm ?? c.lens_width ?? c.value)

        // Legacy combo rows without dimension: use field aliases
        const legacyCalibro = mmRows
            .filter((c: any) => !c.dimension)
            .map((c: any) => c.lens_width ?? c.mm)
        const legacyPonte = mmRows
            .filter((c: any) => !c.dimension)
            .map((c: any) => c.bridge_width ?? c.ponte)
        const legacyAsta = mmRows
            .filter((c: any) => !c.dimension)
            .map((c: any) => c.temple_length ?? c.asta)

        return {
            calibro: uniq([...fromDim('calibro'), ...legacyCalibro, ...frames.map((f) => f.lens_width)]),
            ponte: uniq([...fromDim('ponte'), ...legacyPonte, ...frames.map((f) => f.bridge_width)]),
            asta: uniq([...fromDim('asta'), ...legacyAsta, ...frames.map((f) => f.temple_length)]),
            frameWidth: uniq([
                ...fromDim('frame_width'),
                ...mmRows.filter((c: any) => !c.dimension).map((c: any) => c.frame_width),
                ...frames.map((f) => f.frame_width),
            ]),
            rows: mmRows,
        }
    }, [product, productCalibers])

    const shouldShowFrameMeasurements = useMemo(() => {
        if (!product || isEyeHygiene || isContactLens) return false
        const p = product as any
        const productType = String(p.product_type || '').toLowerCase()
        if (productType === 'accessory') return false
        const frameTypes = ['sunglasses', 'eyeglasses', 'glasses', 'frames', 'eyewear', 'frame', 'prescription_glasses']
        const isFrame = frameTypes.includes(productType) || !!(p.frame_shape || p.frame_material)
        if (!isFrame) return false
        const o = frameMeasurementOptions
        return o.calibro.length > 0 || o.ponte.length > 0 || o.asta.length > 0
    }, [product, isEyeHygiene, isContactLens, frameMeasurementOptions])

    // Helper function to determine if calibers should be shown
    const shouldShowCalibers = useMemo(() => {
        if (!product) {
            console.log('[ProductDetail] shouldShowCalibers: No product')
            return false
        }
        
        if (productCalibers.length === 0) {
            console.log('[ProductDetail] shouldShowCalibers: No calibers loaded', productCalibers)
            return false
        }
        
        const p = product as any
        const productType = p.product_type || ''
        
        // Always show calibers for these product types
        const frameProductTypes = ['sunglasses', 'eyeglasses', 'glasses', 'frames', 'eyewear', 'frame']
        const isFrameProduct = frameProductTypes.includes(productType.toLowerCase())
        const isAccessory = productType.toLowerCase() === 'accessory'
        
        // Measurements can also be configured for contact lenses. Eye hygiene and accessories do not use them.
        const isContactLensProduct = ['contact_lens', 'contact-lenses'].includes(productType.toLowerCase())
        const shouldShow = !isEyeHygiene && !isAccessory && (isFrameProduct || isContactLensProduct)
        
        const result = shouldShow
        
        console.log('[ProductDetail] shouldShowCalibers calculation:', {
            productName: p.name,
            productType,
            isFrameProduct,
            isContactLensProduct,
            isEyeHygiene,
            isContactLens,
            shouldShow,
            result,
            productCalibersLength: productCalibers.length
        })
        
        return result
    }, [product, productCalibers.length, isEyeHygiene, isContactLens])

    // Helper function to check if product belongs to astigmatism sub-subcategory
    // Priority: Configuration type > Sub-subcategory options > Product data
    const isAstigmatismSubSubcategory = useMemo(() => {
        if (!product) return false

        // Priority 1: SphericalConfig doesn't have configuration_type field
        // Form type is determined from contactLensFormConfig.formType instead

        // Priority 2: Check if we have sub-subcategory options with type field
        if (subSubcategoryOptions && subSubcategoryOptions.type === 'astigmatism') {
            if (import.meta.env.DEV) {
                console.log('✅ Detected astigmatism from sub-subcategory options type:', subSubcategoryOptions.type)
            }
            return true
        }

        const p = product as any

        // Priority 3: Check contact_lens_type field
        const lensType = (p.contact_lens_type || '').toLowerCase()
        if (lensType.includes('astigmatism') || lensType.includes('astigmatismo') || lensType.includes('toric')) {
            if (import.meta.env.DEV) {
                console.log('✅ Detected astigmatism from contact_lens_type:', lensType)
            }
            return true
        }

        // Priority 4: Check subcategory slug/name if available
        const subcategorySlug = (p.subcategory?.slug || '').toLowerCase()
        const subcategoryName = (p.subcategory?.name || '').toLowerCase()
        // Check for astigmatism variations: "astigmatism", "astigmatismo", "astighmatism" (typo in admin panel), "toric"
        if (subcategorySlug.includes('astigmatism') || subcategorySlug.includes('astigmatismo') ||
            subcategorySlug.includes('astighmatism') || // Handle typo variant from admin panel
            subcategoryName.includes('astigmatism') || subcategoryName.includes('astigmatismo') ||
            subcategorySlug.includes('toric') || subcategoryName.includes('toric')) {
            if (import.meta.env.DEV) {
                console.log('✅ Detected astigmatism from subcategory name/slug:', { subcategoryName, subcategorySlug })
            }
            return true
        }

        if (import.meta.env.DEV) {
            console.log('ℹ️ Product is NOT astigmatism:', {
                hasSelectedConfig: !!selectedConfig,
                hasSubSubcategoryOptions: !!subSubcategoryOptions,
                subSubcategoryType: subSubcategoryOptions?.type,
                contactLensType: lensType,
                subcategoryName,
                subcategorySlug
            })
        }

        return false
    }, [product, subSubcategoryOptions, selectedConfig])

    const contactLensPackResolution = useMemo(() => {
        if (!isContactLens) {
            return {
                availableUnits: [] as number[],
                allUnitPrices: {} as Record<string, number>,
                allUnitImages: {} as Record<string, string[]>,
            }
        }
        const currentConfig = selectedConfig || selectedAstigmatismConfig
        const allConfigs = isAstigmatismSubSubcategory ? astigmatismConfigs : sphericalConfigs
        return resolveContactLensPackUnits(currentConfig, allConfigs)
    }, [
        isContactLens,
        selectedConfig,
        selectedAstigmatismConfig,
        isAstigmatismSubSubcategory,
        sphericalConfigs,
        astigmatismConfigs,
    ])

    useEffect(() => {
        let isCancelled = false

        const fetchProduct = async () => {
            if (!slug) return

            setLoading(true)
            let productData = await getProductBySlug(slug)

            if (isCancelled) return

            if (productData) {
                setIsManuallySelectingImage(false) // Reset manual selection flag
                // Reset selections when product changes
                setSelectedFrameMaterial('')
                setSelectedLensType('')
                setSelectedCaliber(null) // Reset caliber selection when product changes

                // Log Eye Hygiene fields if present
                const p = productData as any
                if (import.meta.env.DEV && (p.size_volume || p.pack_type || p.expiry_date)) {
                    console.log('👁️ Eye Hygiene Product Detected:', {
                        name: productData.name,
                        size_volume: p.size_volume,
                        pack_type: p.pack_type,
                        expiry_date: p.expiry_date,
                        stock_quantity: productData.stock_quantity,
                        category: productData.category?.name,
                        categorySlug: productData.category?.slug,
                        subCategory: p.subCategory?.name || p.sub_category?.name,
                        subCategorySlug: p.subCategory?.slug || p.sub_category?.slug
                    });
                }

                // Variant selection is now handled by the fetchVariants useEffect
                // This section just resets if product changes
                setSelectedSizeVolumeVariant(null)
                setFetchedVariants([])

                // Check URL parameters for color selection
                const urlParams = new URLSearchParams(window.location.search)
                const colorParam = urlParams.get('color')

                const isContactLensProduct =
                    (() => {
                        const cat = productData.category
                        const slug = (cat?.slug || '').toLowerCase()
                        const name = (cat?.name || '').toLowerCase()
                        return (
                            slug.includes('contact') ||
                            name.includes('contact') ||
                            slug.includes('lens') ||
                            (Array.isArray(p.contact_lens_type) && p.contact_lens_type.length > 0)
                        )
                    })()

                // Contact lenses: never pre-fill tint from URL, product default, or first variant — user must choose.
                // (Frames / other: URL > product default > first variant.)
                if (isContactLensProduct) {
                    setSelectedColor(null)
                    if (colorParam) {
                        const url = new URL(window.location.href)
                        if (url.searchParams.has('color')) {
                            url.searchParams.delete('color')
                            const next = `${url.pathname}${url.search}${url.hash}`
                            window.history.replaceState({}, '', next)
                        }
                    }
                } else if (colorParam) {
                    setSelectedColor(colorParam)
                    if (import.meta.env.DEV) {
                        console.log('🎨 Color from URL parameter:', colorParam)
                    }
                } else {
                    // Frames: normal gallery until user clicks a color
                    setSelectedColor(null)
                }

                setSelectedImageIndex(
                    getDefaultContactLensMainImageIndex(productData as Product, isContactLensProduct)
                )

                // Debug log product data and image info
                if (import.meta.env.DEV) {
                    const imageUrl = getProductImageUrl(productData, 0)

                    console.log('🔍 Product Detail Data:', {
                        id: productData.id,
                        name: productData.name,
                        price: productData.price,
                        priceType: typeof productData.price,
                        sale_price: productData.sale_price,
                        images: productData.images,
                        image: productData.image,
                        image_url: productData.image_url,
                        thumbnail: productData.thumbnail,
                        selectedImageUrl: imageUrl,
                        stock_quantity: productData.stock_quantity,
                        in_stock: productData.in_stock,
                        category: productData.category?.slug,
                        fullProduct: productData
                    })
                }
                setProduct(productData)
                setAccessoryQuantity(1)
                setLoading(false)

                // Related products load in background so the main product UI is not blocked
                const isEyeHygieneProduct = productData.category?.slug?.toLowerCase().includes('eye-hygiene') ||
                    productData.category?.slug?.toLowerCase().includes('hygiene') ||
                    productData.category?.name?.toLowerCase().includes('eye hygiene') ||
                    false

                const relatedLimit = isEyeHygieneProduct ? 8 : 6
                void getRelatedProducts(productData.id, relatedLimit)
                    .then((related) => {
                        if (!isCancelled) {
                            setRelatedProducts(related)
                        }
                    })
                    .catch(() => {})
            } else {
                // Product not found or deleted, redirect to shop
                // This handles both 404 errors and products deleted from admin panel
                // Deleted products are automatically excluded from public API endpoints
                if (!isCancelled) {
                    navigate('/shop')
                }
                if (!isCancelled) {
                    setLoading(false)
                }
            }
        }

        fetchProduct()

        return () => {
            isCancelled = true
        }
    }, [slug, navigate])

    // Product options (frame materials, etc.) are not currently fetched or used
    // If needed in the future, you'll need to:
    // 1. Import getProductOptions from '../../services/productsService'
    // 2. Create a state variable for productOptions
    // 3. Uncomment and use the useEffect below:
    // useEffect(() => {
    //     const fetchOptions = async () => {
    //         try {
    //             const options = await getProductOptions()
    //             // Store and use options here
    //         } catch (error) {
    //             console.error('Error fetching product options:', error)
    //         }
    //     }
    //     fetchOptions()
    // }, [])

    // Fetch Contact Lens Form Configuration from API
    useEffect(() => {
        const fetchFormConfig = async () => {
            if (!product || !isContactLens) {
                setContactLensFormConfig(null)
                // Clear all config state when not a contact lens
                setSphericalConfigs([])
                setSelectedConfig(null)
                setSphericalPowerValues([])
                setAstigmatismConfigs([])
                setSelectedAstigmatismConfig(null)
                return
            }

            // Clear config state at the start of fetch to prevent stale data
            setSphericalConfigs([])
            setSelectedConfig(null)
            setSphericalPowerValues([])
            setAstigmatismConfigs([])
            setSelectedAstigmatismConfig(null)

            const p = product as any

            const applySphericalConfigs = (configs: SphericalConfig[], subCatMeta: { id: number; name: string; slug: string }) => {
                setContactLensFormConfig({
                    formType: 'spherical',
                    subCategory: subCatMeta,
                    formFields: { rightEye: {}, leftEye: {} },
                })
                setSphericalConfigs(configs)
                setSelectedConfig(configs[0])
                const allPowerValues = new Set<string>()
                configs.forEach((config) => {
                    normalizeLensFieldToStrings(config.right_power).forEach((v) => allPowerValues.add(v))
                    normalizeLensFieldToStrings(config.left_power).forEach((v) => allPowerValues.add(v))
                })
                setSphericalPowerValues(
                    Array.from(allPowerValues).sort((a, b) => {
                        const numA = parseFloat(a)
                        const numB = parseFloat(b)
                        if (!isNaN(numA) && !isNaN(numB)) return numA - numB
                        return a.localeCompare(b)
                    })
                )
            }

            const applyAstigmatismConfigs = (
                configs: AstigmatismConfig[],
                subCatMeta: { id: number; name: string; slug: string }
            ) => {
                setContactLensFormConfig({
                    formType: 'astigmatism',
                    subCategory: subCatMeta,
                    formFields: { rightEye: {}, leftEye: {} },
                })
                setAstigmatismConfigs(configs)
                setSelectedAstigmatismConfig(configs[0])
            }

            const embeddedSpherical = getEmbeddedContactLensConfigsFromProduct(
                product,
                'spherical'
            ) as SphericalConfig[]
            if (embeddedSpherical.length > 0) {
                const { id: resolvedId, data: resolvedData } = resolveContactLensSubSubCategoryId(product)
                const subCatMeta = {
                    id: resolvedData?.id ?? embeddedSpherical[0].sub_category_id ?? resolvedId ?? 0,
                    name: resolvedData?.name ?? '',
                    slug: resolvedData?.slug ?? '',
                }
                if (import.meta.env.DEV) {
                    console.log('✅ Using embedded spherical configs from product:', embeddedSpherical.length)
                }
                applySphericalConfigs(embeddedSpherical, subCatMeta)
                return
            }

            const embeddedAstigmatism = getEmbeddedContactLensConfigsFromProduct(
                product,
                'astigmatism'
            ) as AstigmatismConfig[]
            if (embeddedAstigmatism.length > 0) {
                const { id: resolvedId, data: resolvedData } = resolveContactLensSubSubCategoryId(product)
                const subCatMeta = {
                    id: resolvedData?.id ?? embeddedAstigmatism[0].sub_category_id ?? resolvedId ?? 0,
                    name: resolvedData?.name ?? '',
                    slug: resolvedData?.slug ?? '',
                }
                if (import.meta.env.DEV) {
                    console.log('✅ Using embedded astigmatism configs from product:', embeddedAstigmatism.length)
                }
                applyAstigmatismConfigs(embeddedAstigmatism, subCatMeta)
                return
            }

            const { id: resolvedSubCategoryId, data: subCategoryData } =
                resolveContactLensSubSubCategoryId(product)
            const subCategoryId = resolvedSubCategoryId ?? undefined

            // Validate that we have a valid ID (must be a number, not a slug)
            if (!subCategoryId) {
                if (import.meta.env.DEV) {
                    console.warn('⚠️ No sub-sub-category ID found for contact lens product:', product.id, {
                        productName: product.name,
                        productSlug: product.slug,
                        subcategory: p.subcategory,
                        sub_category_id: p.sub_category_id,
                        subcategory_id: p.subcategory_id,
                        category: p.category,
                        fullProduct: p
                    })
                }
                return
            }

            // Ensure it's a number (not a slug/string)
            const numericId = typeof subCategoryId === 'string' ? parseInt(subCategoryId, 10) : subCategoryId
            if (isNaN(numericId) || numericId <= 0) {
                if (import.meta.env.DEV) {
                    console.warn('⚠️ Invalid sub-sub-category ID (not a number):', subCategoryId, 'for product:', product.id, {
                        productName: product.name,
                        type: typeof subCategoryId
                    })
                }
                return
            }

            if (import.meta.env.DEV) {
                console.log('🔍 Detected sub-sub-category ID for contact lens product:', {
                    productId: product.id,
                    productName: product.name,
                    subCategoryId: numericId,
                    subCategoryData: subCategoryData
                })
            }

            // Loading state for form config (currently not displayed in UI)
            try {
                const config = await getContactLensFormConfig(numericId)
                if (config) {
                    setContactLensFormConfig(config)
                    if (import.meta.env.DEV) {
                        console.log('✅ Contact Lens Form Config loaded:', config)
                    }

                    // For Astigmatism, dropdown values are extracted from astigmatismConfigs
                    // (see fetchAstigmatismConfigs useEffect below)
                    if (config.formType === 'astigmatism') {
                        // Astigmatism dropdown values are handled in fetchAstigmatismConfigs
                        // No need to extract here since we use astigmatismConfigs directly
                    } else {
                        // For Spherical, fetch configurations which contain the dropdown values
                        // Filter by product_id to get only configs assigned to this product
                        // This ensures dropdown values are specific to the selected product
                        const configs = await getSphericalConfigsForProduct(numericId, product.id)
                        if (import.meta.env.DEV) {
                            console.log('📦 Fetched spherical configs (filtered by product_id):', {
                                productId: product.id,
                                count: configs?.length || 0,
                                firstConfig: configs?.[0] ? {
                                    id: configs[0].id,
                                    name: configs[0].name,
                                    right_qty: configs[0].right_qty,
                                    right_base_curve: configs[0].right_base_curve,
                                    right_diameter: configs[0].right_diameter,
                                    right_power: configs[0].right_power?.slice(0, 5), // First 5 power values
                                    left_qty: configs[0].left_qty,
                                    left_base_curve: configs[0].left_base_curve,
                                    left_diameter: configs[0].left_diameter,
                                    left_power: configs[0].left_power?.slice(0, 5) // First 5 power values
                                } : null
                            })
                        }
                        if (configs && configs.length > 0) {
                            setSphericalConfigs(configs)
                            // Auto-select first config if available
                            if (configs.length > 0) {
                                setSelectedConfig(configs[0])
                                if (import.meta.env.DEV) {
                                    console.log('✅ Selected first config:', {
                                        id: configs[0].id,
                                        right_qty: configs[0].right_qty,
                                        right_base_curve: configs[0].right_base_curve,
                                        right_diameter: configs[0].right_diameter
                                    })
                                }
                            }

                            // Extract power values from all spherical configs (right_power and left_power arrays)
                            // IMPORTANT: Only use power values from spherical configs, NOT from astigmatism dropdown API
                            // These values are already filtered by product_id since configs are filtered
                            const allPowerValues = new Set<string>()
                            configs.forEach(config => {
                                // Safely extract power values - handle null, undefined, and empty arrays
                                const rightPower = (config.right_power && Array.isArray(config.right_power)) ? config.right_power : []
                                const leftPower = (config.left_power && Array.isArray(config.left_power)) ? config.left_power : []

                                // Add all power values to the set (handles both string and number arrays)
                                // Filter out null, undefined, and empty string values
                                rightPower.forEach(v => {
                                    if (v != null && v !== '') {
                                        allPowerValues.add(String(v))
                                    }
                                })
                                leftPower.forEach(v => {
                                    if (v != null && v !== '') {
                                        allPowerValues.add(String(v))
                                    }
                                })
                            })

                            // Convert to sorted array of strings
                            const powerValuesArray = Array.from(allPowerValues).sort((a, b) => {
                                const numA = parseFloat(a)
                                const numB = parseFloat(b)
                                if (!isNaN(numA) && !isNaN(numB)) {
                                    return numA - numB
                                }
                                return a.localeCompare(b)
                            })

                            if (import.meta.env.DEV) {
                                console.log('✅ Extracted power values:', {
                                    total: powerValuesArray.length,
                                    first10: powerValuesArray.slice(0, 10)
                                })
                            }

                            // Store in spherical power values state (NOT in astigmatism dropdown values)
                            setSphericalPowerValues(powerValuesArray)

                            // Astigmatism dropdown values are not used for spherical forms

                            if (import.meta.env.DEV) {
                                console.log('✅ Spherical configurations loaded:', {
                                    count: configs.length,
                                    powerValues: powerValuesArray.length,
                                    powerValuesArray,
                                    configs: configs
                                })
                            }
                        } else {
                            // No configs found - create a default fallback configuration
                            // This allows users to still see the form and enter values
                            console.info('ℹ️ API returned empty spherical configs - creating fallback form configuration')
                            
                            setContactLensFormConfig({
                                formType: 'spherical',
                                subCategory: subCategoryData || {
                                    id: numericId,
                                    name: '',
                                    slug: ''
                                },
                                formFields: {
                                    rightEye: {
                                        qty: { type: 'number', label: 'Quantity', required: true, default: 1 },
                                        base_curve: { type: 'number', label: 'Base Curve', required: true, default: 8.5 },
                                        diameter: { type: 'number', label: 'Diameter', required: true, default: 14.2 },
                                        power: { type: 'number', label: 'Power', required: true, default: 0 }
                                    },
                                    leftEye: {
                                        qty: { type: 'number', label: 'Quantity', required: true, default: 1 },
                                        base_curve: { type: 'number', label: 'Base Curve', required: true, default: 8.5 },
                                        diameter: { type: 'number', label: 'Diameter', required: true, default: 14.2 },
                                        power: { type: 'number', label: 'Power', required: true, default: 0 }
                                    }
                                }
                            })
                            
                            // Set empty configs array but keep the form visible
                            setSphericalConfigs([])
                            setSelectedConfig(null)
                            
                            // Set common power values as fallback
                            const fallbackPowerValues = ['-8.00', '-7.50', '-7.00', '-6.50', '-6.00', '-5.50', '-5.00', '-4.50', '-4.00', '-3.50', '-3.00', '-2.50', '-2.00', '-1.50', '-1.00', '-0.75', '-0.50', '-0.25', '0.00', '+0.25', '+0.50', '+0.75', '+1.00', '+1.25', '+1.50', '+1.75', '+2.00', '+2.25', '+2.50', '+2.75', '+3.00', '+3.50', '+4.00', '+4.50', '+5.00', '+5.50', '+6.00', '+6.50', '+7.00', '+8.00']
                            setSphericalPowerValues(fallbackPowerValues)
                        }
                    }
                } else {
                    // Config endpoint failed (404 or other error) - try fallback: fetch spherical configs directly
                    if (import.meta.env.DEV) {
                        console.warn('⚠️ Failed to load contact lens form config for sub-category:', subCategoryId, '- trying fallback: fetching spherical configs directly')
                    }

                    // Fallback: Try to fetch spherical configs directly
                    // If configs exist, assume it's a spherical form
                    // Filter by product_id to get only configs assigned to this product
                    const configs = await getSphericalConfigsForProduct(numericId, product.id)
                    if (configs && configs.length > 0) {
                        // Create a minimal config object for spherical form
                        setContactLensFormConfig({
                            formType: 'spherical',
                            subCategory: subCategoryData || {
                                id: numericId,
                                name: '',
                                slug: ''
                            },
                            formFields: {
                                rightEye: {},
                                leftEye: {}
                            }
                        })

                        setSphericalConfigs(configs)
                        // Auto-select first config if available
                        if (configs.length > 0) {
                            setSelectedConfig(configs[0])
                        }

                        // Extract power values from all spherical configs
                        // IMPORTANT: Only use power values from spherical configs, NOT from astigmatism dropdown API
                        const allPowerValues = new Set<string>()
                        configs.forEach(config => {
                            // Safely extract power values - handle null, undefined, and empty arrays
                            const rightPower = (config.right_power && Array.isArray(config.right_power)) ? config.right_power : []
                            const leftPower = (config.left_power && Array.isArray(config.left_power)) ? config.left_power : []

                            // Filter out null, undefined, and empty string values
                            rightPower.forEach(v => {
                                if (v != null && v !== '') {
                                    allPowerValues.add(String(v))
                                }
                            })
                            leftPower.forEach(v => {
                                if (v != null && v !== '') {
                                    allPowerValues.add(String(v))
                                }
                            })
                        })

                        const powerValuesArray = Array.from(allPowerValues).sort((a, b) => {
                            const numA = parseFloat(a)
                            const numB = parseFloat(b)
                            if (!isNaN(numA) && !isNaN(numB)) {
                                return numA - numB
                            }
                            return a.localeCompare(b)
                        })

                        setSphericalPowerValues(powerValuesArray)

                        if (import.meta.env.DEV) {
                            console.log('✅ Spherical configurations loaded (fallback):', {
                                count: configs.length,
                                powerValues: powerValuesArray.length,
                                powerValuesArray,
                                configs: configs
                            })
                        }
                    } else {
                        // No configs found - create a default fallback configuration
                        // This allows users to still see the form and enter values
                        console.info('ℹ️ API returned empty spherical configs for sub-category:', subCategoryId, '- creating fallback form configuration')
                        
                        setContactLensFormConfig({
                            formType: 'spherical',
                            subCategory: subCategoryData || {
                                id: numericId,
                                name: '',
                                slug: ''
                            },
                            formFields: {
                                rightEye: {
                                    qty: { type: 'number', label: 'Quantity', required: true, default: 1 },
                                    base_curve: { type: 'number', label: 'Base Curve', required: true, default: 8.5 },
                                    diameter: { type: 'number', label: 'Diameter', required: true, default: 14.2 },
                                    power: { type: 'number', label: 'Power', required: true, default: 0 }
                                },
                                leftEye: {
                                    qty: { type: 'number', label: 'Quantity', required: true, default: 1 },
                                    base_curve: { type: 'number', label: 'Base Curve', required: true, default: 8.5 },
                                    diameter: { type: 'number', label: 'Diameter', required: true, default: 14.2 },
                                    power: { type: 'number', label: 'Power', required: true, default: 0 }
                                }
                            }
                        })
                        
                        // Set empty configs array but keep the form visible
                        setSphericalConfigs([])
                        setSelectedConfig(null)
                        
                        // Set common power values as fallback
                        const fallbackPowerValues = ['-8.00', '-7.50', '-7.00', '-6.50', '-6.00', '-5.50', '-5.00', '-4.50', '-4.00', '-3.50', '-3.00', '-2.50', '-2.00', '-1.50', '-1.00', '-0.75', '-0.50', '-0.25', '0.00', '+0.25', '+0.50', '+0.75', '+1.00', '+1.25', '+1.50', '+1.75', '+2.00', '+2.25', '+2.50', '+2.75', '+3.00', '+3.50', '+4.00', '+4.50', '+5.00', '+5.50', '+6.00', '+6.50', '+7.00', '+8.00']
                        setSphericalPowerValues(fallbackPowerValues)
                    }
                }
            } catch (error) {
                console.error('Error fetching contact lens form config:', error)
                // Try fallback on error as well
                try {
                    // Filter by product_id to get only configs assigned to this product
                    const configs = await getSphericalConfigsForProduct(numericId, product.id)
                    if (configs && configs.length > 0) {
                        setContactLensFormConfig({
                            formType: 'spherical',
                            subCategory: subCategoryData || {
                                id: numericId,
                                name: '',
                                slug: ''
                            },
                            formFields: {
                                rightEye: {},
                                leftEye: {}
                            }
                        })
                        setSphericalConfigs(configs)
                        if (configs.length > 0) {
                            setSelectedConfig(configs[0])
                        }

                        // Extract power values from all spherical configs
                        // IMPORTANT: Only use power values from spherical configs, NOT from astigmatism dropdown API
                        const allPowerValues = new Set<string>()
                        configs.forEach(config => {
                            // Safely extract power values - handle null, undefined, and empty arrays
                            const rightPower = (config.right_power && Array.isArray(config.right_power)) ? config.right_power : []
                            const leftPower = (config.left_power && Array.isArray(config.left_power)) ? config.left_power : []

                            // Filter out null, undefined, and empty string values
                            rightPower.forEach(v => {
                                if (v != null && v !== '') {
                                    allPowerValues.add(String(v))
                                }
                            })
                            leftPower.forEach(v => {
                                if (v != null && v !== '') {
                                    allPowerValues.add(String(v))
                                }
                            })
                        })

                        const powerValuesArray = Array.from(allPowerValues).sort((a, b) => {
                            const numA = parseFloat(a)
                            const numB = parseFloat(b)
                            if (!isNaN(numA) && !isNaN(numB)) {
                                return numA - numB
                            }
                            return a.localeCompare(b)
                        })

                        setSphericalPowerValues(powerValuesArray)
                    }
                } catch (fallbackError) {
                    console.error('Error in fallback fetch:', fallbackError)
                    
                    // Create fallback configuration even on error
                    console.info('ℹ️ Creating fallback form configuration due to API error')
                    
                    setContactLensFormConfig({
                        formType: 'spherical',
                        subCategory: subCategoryData || {
                            id: numericId,
                            name: '',
                            slug: ''
                        },
                        formFields: {
                            rightEye: {
                                qty: { type: 'number', label: 'Quantity', required: true, default: 1 },
                                base_curve: { type: 'number', label: 'Base Curve', required: true, default: 8.5 },
                                diameter: { type: 'number', label: 'Diameter', required: true, default: 14.2 },
                                power: { type: 'number', label: 'Power', required: true, default: 0 }
                            },
                            leftEye: {
                                qty: { type: 'number', label: 'Quantity', required: true, default: 1 },
                                base_curve: { type: 'number', label: 'Base Curve', required: true, default: 8.5 },
                                diameter: { type: 'number', label: 'Diameter', required: true, default: 14.2 },
                                power: { type: 'number', label: 'Power', required: true, default: 0 }
                            }
                        }
                    })
                    
                    // Set empty configs array but keep the form visible
                    setSphericalConfigs([])
                    setSelectedConfig(null)
                    
                    // Set common power values as fallback
                    const fallbackPowerValues = ['-8.00', '-7.50', '-7.00', '-6.50', '-6.00', '-5.50', '-5.00', '-4.50', '-4.00', '-3.50', '-3.00', '-2.50', '-2.00', '-1.50', '-1.00', '-0.75', '-0.50', '-0.25', '0.00', '+0.25', '+0.50', '+0.75', '+1.00', '+1.25', '+1.50', '+1.75', '+2.00', '+2.25', '+2.50', '+2.75', '+3.00', '+3.50', '+4.00', '+4.50', '+5.00', '+5.50', '+6.00', '+6.50', '+7.00', '+8.00']
                    setSphericalPowerValues(fallbackPowerValues)
                }
            } finally {
                // Form config loading complete
            }
        }

        fetchFormConfig()
    }, [product?.id, isContactLens])

    // Fetch Eye Hygiene Options (only for legacy products without variants)
    useEffect(() => {
        const fetchEyeHygieneOptions = async () => {
            if (!product || !isEyeHygiene) {
                setEyeHygieneOptions({ size_volume: [], pack_type: [] })
                setEyeHygieneFormData({ size_volume: '', pack_type: '', quantity: 1 })
                return
            }

            try {
                const p = product as any

                // Skip API call if product has variants - use variants instead (handle both property names)
                const variantsArray = p.sizeVolumeVariants || p.size_volume_variants
                const hasVariants = variantsArray && Array.isArray(variantsArray) && variantsArray.length > 0

                if (hasVariants) {
                    // Products with variants don't need options from API
                    setEyeHygieneOptions({ size_volume: [], pack_type: [] })
                    return
                }

                // Only fetch options for products without variants (legacy support)
                const subCategoryId = p.subCategory?.id || p.sub_category?.id || p.subcategory?.id || p.sub_category_id

                if (subCategoryId) {
                    try {
                        const options = await getEyeHygieneOptions(subCategoryId)
                        if (options) {
                            setEyeHygieneOptions(options)
                            if (import.meta.env.DEV) {
                                console.log('✅ Eye Hygiene Options loaded:', options)
                            }
                        } else {
                            // If API returns null, try to use product's own data as fallback
                            const fallbackOptions: EyeHygieneOptions = {
                                size_volume: p.size_volume ? [p.size_volume] : [],
                                pack_type: p.pack_type ? [p.pack_type] : []
                            }
                            setEyeHygieneOptions(fallbackOptions)
                            // Auto-select if only one option
                            if (fallbackOptions.size_volume.length === 1) {
                                setEyeHygieneFormData(prev => ({
                                    ...prev,
                                    size_volume: fallbackOptions.size_volume[0]
                                }))
                            }
                            if (fallbackOptions.pack_type.length === 1) {
                                setEyeHygieneFormData(prev => ({
                                    ...prev,
                                    pack_type: fallbackOptions.pack_type[0]
                                }))
                            }
                        }
                    } catch (apiError: any) {
                        // API call failed (404 or other error) - use product's own data as fallback
                        if (import.meta.env.DEV) {
                            console.warn('⚠️ Eye Hygiene Options API not available, using product data:', apiError.message)
                        }
                        const fallbackOptions: EyeHygieneOptions = {
                            size_volume: p.size_volume ? [p.size_volume] : [],
                            pack_type: p.pack_type ? [p.pack_type] : []
                        }
                        setEyeHygieneOptions(fallbackOptions)
                        // Auto-select if only one option
                        if (fallbackOptions.size_volume.length === 1) {
                            setEyeHygieneFormData(prev => ({
                                ...prev,
                                size_volume: fallbackOptions.size_volume[0]
                            }))
                        }
                        if (fallbackOptions.pack_type.length === 1) {
                            setEyeHygieneFormData(prev => ({
                                ...prev,
                                pack_type: fallbackOptions.pack_type[0]
                            }))
                        }
                    }
                } else {
                    // No subcategory ID - use product's own data as fallback
                    const fallbackOptions: EyeHygieneOptions = {
                        size_volume: p.size_volume ? [p.size_volume] : [],
                        pack_type: p.pack_type ? [p.pack_type] : []
                    }
                    setEyeHygieneOptions(fallbackOptions)
                    // Auto-select if only one option
                    if (fallbackOptions.size_volume.length === 1) {
                        setEyeHygieneFormData(prev => ({
                            ...prev,
                            size_volume: fallbackOptions.size_volume[0]
                        }))
                    }
                    if (fallbackOptions.pack_type.length === 1) {
                        setEyeHygieneFormData(prev => ({
                            ...prev,
                            pack_type: fallbackOptions.pack_type[0]
                        }))
                    }
                }
            } catch (error) {
                // Final fallback - use product's own data
                const p = product as any
                const fallbackOptions: EyeHygieneOptions = {
                    size_volume: p.size_volume ? [p.size_volume] : [],
                    pack_type: p.pack_type ? [p.pack_type] : []
                }
                setEyeHygieneOptions(fallbackOptions)
                if (import.meta.env.DEV) {
                    console.warn('⚠️ Error fetching Eye Hygiene options, using fallback:', error)
                }
            }
        }

        fetchEyeHygieneOptions()
    }, [product?.id, isEyeHygiene])

    // Load ProductSizeVolume variants (embedded on product or dedicated records with size_volume)
    useEffect(() => {
        const applySizeVolumeVariantSelection = (variants: SizeVolumeVariant[]) => {
            setFetchedVariants(variants)
            const firstActiveVariant = variants.find((v) => v.is_active !== false && v.size_volume)
            if (firstActiveVariant) {
                setSelectedSizeVolumeVariant({
                    id: firstActiveVariant.id,
                    size_volume: firstActiveVariant.size_volume,
                    pack_type: firstActiveVariant.pack_type || null,
                    price: Number(firstActiveVariant.price || 0),
                    compare_at_price: firstActiveVariant.compare_at_price ? Number(firstActiveVariant.compare_at_price) : null,
                    stock_quantity: Number(firstActiveVariant.stock_quantity || 0),
                    stock_status: (firstActiveVariant.stock_status || 'in_stock') as 'in_stock' | 'out_of_stock' | 'backorder',
                    expiry_date: firstActiveVariant.expiry_date || null,
                    image_url: firstActiveVariant.image_url || null,
                    is_active: firstActiveVariant.is_active !== false,
                    sort_order: firstActiveVariant.sort_order || 0
                })
            } else {
                setSelectedSizeVolumeVariant(null)
            }
        }

        const fetchVariants = async () => {
            if (!product || !isEyeHygiene || !product.id) {
                setFetchedVariants([])
                setSelectedSizeVolumeVariant(null)
                return
            }

            const p = product as any
            const embedded = (p.sizeVolumeVariants || p.size_volume_variants || []).filter(
                (v: SizeVolumeVariant) => v && v.size_volume
            )
            if (embedded.length > 0) {
                applySizeVolumeVariantSelection(embedded)
                return
            }

            // Named eye-hygiene variants use productEyeHygieneVariants — do not treat as size/volume rows
            if (productEyeHygieneVariants.length > 0) {
                setFetchedVariants([])
                setSelectedSizeVolumeVariant(null)
                return
            }

            setVariantsLoading(true)
            try {
                const variants = await getSizeVolumeVariants(product.id)
                const sizeVolumeOnly = (variants || []).filter(
                    (v: SizeVolumeVariant) => Boolean(v.size_volume)
                )
                if (sizeVolumeOnly.length > 0) {
                    applySizeVolumeVariantSelection(sizeVolumeOnly)
                } else {
                    setFetchedVariants([])
                    setSelectedSizeVolumeVariant(null)
                }
            } catch (error) {
                console.error('Error fetching variants:', error)
                setFetchedVariants([])
                setSelectedSizeVolumeVariant(null)
            } finally {
                setVariantsLoading(false)
            }
        }

        fetchVariants()
    }, [product?.id, isEyeHygiene, productEyeHygieneVariants.length])

    // Fetch Contact Lens Options from sub-subcategory (aggregated from products) as fallback
    useEffect(() => {
        const fetchContactLensOptions = async () => {
            if (!product || !isContactLens) {
                setSubSubcategoryOptions(null)
                return
            }

            const p = product as any
            // Get sub-sub-category ID using the same enhanced detection logic
            let subCategoryId: number | string | undefined = undefined
            let subCategoryData: any = null

            // Priority 1: Check direct subcategory field (MUST have parent_id to be a sub-subcategory)
            if (p.subcategory?.parent_id) {
                subCategoryId = p.subcategory.id
                subCategoryData = p.subcategory
            }

            // Priority 2: Check alternative field names (but verify parent_id exists)
            if (!subCategoryId) {
                const possibleSubcategory = p.sub_category || p.subcategory
                if (possibleSubcategory?.parent_id) {
                    subCategoryId = possibleSubcategory.id
                    subCategoryData = possibleSubcategory
                }
            }

            // Priority 3: Check nested category structure
            if (!subCategoryId && p.category?.subcategories) {
                for (const subcat of p.category.subcategories) {
                    if (subcat.children && subcat.children.length > 0) {
                        // Use the first child that has a parent_id
                        const child = subcat.children.find((c: any) => c.parent_id)
                        if (child) {
                            subCategoryId = child.id
                            subCategoryData = child
                            break
                        }
                    }
                }
            }

            // Validate that we have a sub-subcategory (MUST have parent_id)
            if (!subCategoryId || !subCategoryData?.parent_id) {
                if (import.meta.env.DEV) {
                    console.warn('⚠️ Cannot fetch contact lens options: Product does not have a valid sub-subcategory (parent_id is required)', {
                        productId: product.id,
                        productName: product.name,
                        subcategory: p.subcategory,
                        hasParentId: !!subCategoryData?.parent_id
                    })
                }
                return
            }

            // Ensure it's a number (not a slug/string)
            const numericId = typeof subCategoryId === 'string' ? parseInt(subCategoryId, 10) : subCategoryId
            if (isNaN(numericId) || numericId <= 0) {
                if (import.meta.env.DEV) {
                    console.warn('⚠️ Invalid sub-subcategory ID:', subCategoryId)
                }
                return
            }

            // Validate subcategory type (must be Spherical or Astigmatism/Toric)
            const subcategoryName = (subCategoryData.name || '').toLowerCase()
            const isSpherical = /spherical|sferiche|sferica/i.test(subcategoryName)
            const isAstigmatism = /astigmatism|astigmatismo|toric|torica/i.test(subcategoryName)

            if (!isSpherical && !isAstigmatism) {
                if (import.meta.env.DEV) {
                    console.warn('⚠️ Sub-subcategory is not Spherical or Astigmatism/Toric type:', {
                        subcategoryId: numericId,
                        subcategoryName: subCategoryData.name,
                        productId: product.id
                    })
                }
                return
            }

            if (import.meta.env.DEV) {
                console.log('🔍 Fetching contact lens options for sub-subcategory:', {
                    subcategoryId: numericId,
                    subcategoryName: subCategoryData.name,
                    parentId: subCategoryData.parent_id,
                    type: isSpherical ? 'spherical' : 'astigmatism',
                    productId: product.id
                })
            }

            try {
                // Fetch aggregated options from all products in this sub-subcategory
                const options = await getContactLensOptions(numericId)
                if (options) {
                    setSubSubcategoryOptions({
                        type: options.type,
                        powerOptions: options.powerOptions || [],
                        baseCurveOptions: options.baseCurveOptions || [],
                        diameterOptions: options.diameterOptions || [],
                        cylinderOptions: options.cylinderOptions || [],
                        axisOptions: options.axisOptions || []
                    })

                    if (import.meta.env.DEV) {
                        console.log('✅ Contact Lens Options loaded from sub-subcategory:', {
                            type: options.type,
                            powerCount: options.powerOptions?.length || 0,
                            baseCurveCount: options.baseCurveOptions?.length || 0,
                            diameterCount: options.diameterOptions?.length || 0,
                            cylinderCount: options.cylinderOptions?.length || 0,
                            axisCount: options.axisOptions?.length || 0,
                            productCount: options.productCount
                        })
                    }
                }
            } catch (error: any) {
                // Only log error if it's not a validation error (400/404)
                if (error?.response?.status === 404) {
                    if (import.meta.env.DEV) {
                        console.warn('⚠️ Sub-subcategory not found:', numericId)
                    }
                } else if (error?.response?.status === 400) {
                    if (import.meta.env.DEV) {
                        console.warn('⚠️ Invalid sub-subcategory:', error?.response?.data?.message || 'Validation failed')
                    }
                } else {
                    console.error('Error fetching contact lens options:', error)
                }
            }
        }

        fetchContactLensOptions()
    }, [product?.id, isContactLens])

    // Fetch Astigmatism Configurations and Extract Dropdown Values (for astigmatism forms)
    useEffect(() => {
        const fetchAstigmatismConfigs = async () => {
            // Only fetch if form type is astigmatism
            const formType = contactLensFormConfig?.formType ||
                (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

            // Clear astigmatism configs if form type is not astigmatism
            if (formType !== 'astigmatism' || !isContactLens || !product) {
                setAstigmatismConfigs([])
                setSelectedAstigmatismConfig(null)
                return
            }

            const embeddedAstigmatism = getEmbeddedContactLensConfigsFromProduct(
                product,
                'astigmatism'
            ) as AstigmatismConfig[]
            if (embeddedAstigmatism.length > 0) {
                return
            }

            // Clear configs at start of fetch to prevent stale data
            setAstigmatismConfigs([])
            setSelectedAstigmatismConfig(null)

            if (formType === 'astigmatism' && isContactLens && product) {
                try {
                    const { id: resolvedSubCategoryId } = resolveContactLensSubSubCategoryId(product)
                    if (!resolvedSubCategoryId || resolvedSubCategoryId <= 0) {
                        if (import.meta.env.DEV) {
                            console.warn('⚠️ No sub-sub-category ID found for fetching astigmatism configs')
                        }
                        return
                    }

                    const numericId = resolvedSubCategoryId

                    // Fetch astigmatism configurations
                    // Filter by product_id to get only configs assigned to this product
                    // This ensures dropdown values are specific to the selected product
                    const configs = await getAstigmatismConfigsForProduct(numericId, product.id)

                    if (import.meta.env.DEV) {
                        console.log('📦 Fetched astigmatism configs (filtered by product_id):', {
                            productId: product.id,
                            count: configs?.length || 0,
                            firstConfig: configs?.[0] ? {
                                id: configs[0].id,
                                name: configs[0].name,
                                right_qty: configs[0].right_qty,
                                right_base_curve: configs[0].right_base_curve,
                                right_diameter: configs[0].right_diameter,
                                right_power: configs[0].right_power?.slice(0, 5),
                                right_cylinder: configs[0].right_cylinder,
                                right_axis: configs[0].right_axis?.slice(0, 5)
                            } : null
                        })
                    }

                    if (configs && configs.length > 0) {
                        // Store astigmatism configs in state
                        setAstigmatismConfigs(configs)
                        // Auto-select first config if available
                        if (configs.length > 0) {
                            setSelectedAstigmatismConfig(configs[0])
                            if (import.meta.env.DEV) {
                                console.log('✅ Selected first astigmatism config:', {
                                    id: configs[0].id,
                                    right_qty: configs[0].right_qty,
                                    right_base_curve: configs[0].right_base_curve,
                                    right_diameter: configs[0].right_diameter
                                })
                            }
                        }

                        // Extract unique dropdown values from all configurations
                        // These values are already filtered by product_id since configs are filtered
                        const allPowerValues = new Set<string>()
                        const allCylinderValues = new Set<string>()
                        const allAxisValues = new Set<string>()

                        configs.forEach(config => {
                            // Extract power values
                            if (config.right_power && Array.isArray(config.right_power)) {
                                config.right_power.forEach(v => {
                                    if (v != null && v !== '') allPowerValues.add(String(v))
                                })
                            }
                            if (config.left_power && Array.isArray(config.left_power)) {
                                config.left_power.forEach(v => {
                                    if (v != null && v !== '') allPowerValues.add(String(v))
                                })
                            }

                            // Extract cylinder values
                            if (config.right_cylinder && Array.isArray(config.right_cylinder)) {
                                config.right_cylinder.forEach(v => {
                                    if (v != null && v !== '') allCylinderValues.add(String(v))
                                })
                            }
                            if (config.left_cylinder && Array.isArray(config.left_cylinder)) {
                                config.left_cylinder.forEach(v => {
                                    if (v != null && v !== '') allCylinderValues.add(String(v))
                                })
                            }

                            // Extract axis values
                            if (config.right_axis && Array.isArray(config.right_axis)) {
                                config.right_axis.forEach(v => {
                                    if (v != null && v !== '') allAxisValues.add(String(v))
                                })
                            }
                            if (config.left_axis && Array.isArray(config.left_axis)) {
                                config.left_axis.forEach(v => {
                                    if (v != null && v !== '') allAxisValues.add(String(v))
                                })
                            }
                        })

                        if (import.meta.env.DEV) {
                            console.log('✅ Astigmatism dropdown values extracted from configurations:', {
                                configsCount: configs.length,
                                power: allPowerValues.size,
                                cylinder: allCylinderValues.size,
                                axis: allAxisValues.size,
                                powerValues: Array.from(allPowerValues).slice(0, 10),
                                cylinderValues: Array.from(allCylinderValues),
                                axisValues: Array.from(allAxisValues).slice(0, 10)
                            })
                        }
                    } else {
                        // API returned empty configs - clear all astigmatism config state
                        setAstigmatismConfigs([])
                        setSelectedAstigmatismConfig(null)
                        if (import.meta.env.DEV) {
                            console.info('ℹ️ API returned empty astigmatism configs - dropdowns will be empty (this is expected until admin adds configs)')
                        }
                    }
                } catch (error) {
                    console.error('Error fetching astigmatism configurations:', error)
                    // Clear configs on error to prevent stale data
                    setAstigmatismConfigs([])
                    setSelectedAstigmatismConfig(null)
                }
            }
        }

        fetchAstigmatismConfigs()
    }, [contactLensFormConfig?.formType, isAstigmatismSubSubcategory, isContactLens, product])

    // ALL HOOKS MUST BE CALLED BEFORE ANY CONDITIONAL RETURNS
    // This ensures hooks run in the same order on every render

    // Qty Options - ONLY from API configs arrays (sphericalConfigs or astigmatismConfigs)
    // Note: Currently unused as qty is a number input, but kept for potential future dropdown use
    void useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        // ONLY use configs arrays from API - no formFields or dropdownValues
        // Priority 1: Use all configs to aggregate qty options
        if (formType === 'spherical' && sphericalConfigs.length > 0) {
            const allQtyOptions = new Set<string | number>()
            sphericalConfigs.forEach(config => {
                if (config.right_qty && Array.isArray(config.right_qty)) {
                    config.right_qty.forEach(qty => {
                        if (qty != null && qty !== '') {
                            allQtyOptions.add(qty)
                        }
                    })
                }
                if (config.left_qty && Array.isArray(config.left_qty)) {
                    config.left_qty.forEach(qty => {
                        if (qty != null && qty !== '') {
                            allQtyOptions.add(qty)
                        }
                    })
                }
            })
            if (allQtyOptions.size > 0) {
                const sortedOptions = Array.from(allQtyOptions).sort((a, b) => {
                    const numA = typeof a === 'string' ? parseFloat(a) : a
                    const numB = typeof b === 'string' ? parseFloat(b) : b
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return numA - numB
                    }
                    return String(a).localeCompare(String(b))
                })
                if (import.meta.env.DEV) {
                    console.log('✅ Using qty options from spherical configs:', sortedOptions)
                }
                return sortedOptions.map(v => String(v))
            }
        }

        if (formType === 'astigmatism' && astigmatismConfigs.length > 0) {
            const allQtyOptions = new Set<string | number>()
            astigmatismConfigs.forEach(config => {
                if (config.right_qty && Array.isArray(config.right_qty)) {
                    config.right_qty.forEach(qty => {
                        if (qty != null && qty !== '') {
                            allQtyOptions.add(qty)
                        }
                    })
                }
                if (config.left_qty && Array.isArray(config.left_qty)) {
                    config.left_qty.forEach(qty => {
                        if (qty != null && qty !== '') {
                            allQtyOptions.add(qty)
                        }
                    })
                }
            })
            if (allQtyOptions.size > 0) {
                const sortedOptions = Array.from(allQtyOptions).sort((a, b) => {
                    const numA = typeof a === 'string' ? parseFloat(a) : a
                    const numB = typeof b === 'string' ? parseFloat(b) : b
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return numA - numB
                    }
                    return String(a).localeCompare(String(b))
                })
                if (import.meta.env.DEV) {
                    console.log('✅ Using qty options from astigmatism configs:', sortedOptions)
                }
                return sortedOptions.map(v => String(v))
            }
        }

        // Debug: Log why no options are available (expected when API returns empty configs)
        if (import.meta.env.DEV) {
            console.info('ℹ️ No qty options available (API returned empty configs - this is expected):', {
                formType,
                configsCount: formType === 'spherical' ? sphericalConfigs.length : astigmatismConfigs.length,
                message: 'Dropdowns will be empty until admin adds configs via API'
            })
        }

        // No fallback - return empty array if no API data
        return []
    }, [contactLensFormConfig, selectedConfig, selectedAstigmatismConfig, sphericalConfigs, astigmatismConfigs, isAstigmatismSubSubcategory])

    // Base Curve Options - Currently unused as base curve is a fixed value from config
    void useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        // ONLY use configs arrays from API - no formFields or dropdownValues
        // Priority 1: Use all configs to aggregate base curve options
        if (formType === 'spherical' && sphericalConfigs.length > 0) {
            const allBCOptions = new Set<string | number>()
            sphericalConfigs.forEach(config => {
                if (config.right_base_curve && Array.isArray(config.right_base_curve)) {
                    config.right_base_curve.forEach(bc => {
                        if (bc != null && bc !== '') {
                            allBCOptions.add(bc)
                        }
                    })
                }
                if (config.left_base_curve && Array.isArray(config.left_base_curve)) {
                    config.left_base_curve.forEach(bc => {
                        if (bc != null && bc !== '') {
                            allBCOptions.add(bc)
                        }
                    })
                }
            })
            if (allBCOptions.size > 0) {
                const sortedOptions = Array.from(allBCOptions).sort((a, b) => {
                    const numA = typeof a === 'string' ? parseFloat(a) : a
                    const numB = typeof b === 'string' ? parseFloat(b) : b
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return numA - numB
                    }
                    return String(a).localeCompare(String(b))
                })
                if (import.meta.env.DEV) {
                    console.log('✅ Using base curve options from spherical configs:', sortedOptions)
                }
                return sortedOptions.map(v => String(v))
            }
        }

        if (formType === 'astigmatism' && astigmatismConfigs.length > 0) {
            const allBCOptions = new Set<string | number>()
            astigmatismConfigs.forEach(config => {
                if (config.right_base_curve && Array.isArray(config.right_base_curve)) {
                    config.right_base_curve.forEach(bc => {
                        if (bc != null && bc !== '') {
                            allBCOptions.add(bc)
                        }
                    })
                }
                if (config.left_base_curve && Array.isArray(config.left_base_curve)) {
                    config.left_base_curve.forEach(bc => {
                        if (bc != null && bc !== '') {
                            allBCOptions.add(bc)
                        }
                    })
                }
            })
            if (allBCOptions.size > 0) {
                const sortedOptions = Array.from(allBCOptions).sort((a, b) => {
                    const numA = typeof a === 'string' ? parseFloat(a) : a
                    const numB = typeof b === 'string' ? parseFloat(b) : b
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return numA - numB
                    }
                    return String(a).localeCompare(String(b))
                })
                if (import.meta.env.DEV) {
                    console.log('✅ Using base curve options from astigmatism configs:', sortedOptions)
                }
                return sortedOptions.map(v => String(v))
            }
        }

        // Debug: Log why no options are available (expected when API returns empty configs)
        if (import.meta.env.DEV) {
            console.info('ℹ️ No base curve options available (API returned empty configs - this is expected):', {
                formType,
                configsCount: formType === 'spherical' ? sphericalConfigs.length : astigmatismConfigs.length,
                message: 'Dropdowns will be empty until admin adds configs via API'
            })
        }

        // No fallback - return empty array if no API data
        // All dropdown values must come ONLY from API configs arrays (sphericalConfigs or astigmatismConfigs)
        return []
    }, [contactLensFormConfig, product, isContactLens, selectedConfig, selectedAstigmatismConfig, sphericalConfigs, astigmatismConfigs, isAstigmatismSubSubcategory])

    // Diameter Options - Currently unused as diameter is a fixed value from config
    void useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        // ONLY use configs arrays from API - no formFields or dropdownValues
        // Priority 1: Use all configs to aggregate diameter options
        if (formType === 'spherical' && sphericalConfigs.length > 0) {
            const allDiaOptions = new Set<string | number>()
            sphericalConfigs.forEach(config => {
                if (config.right_diameter && Array.isArray(config.right_diameter)) {
                    config.right_diameter.forEach(dia => {
                        if (dia != null && dia !== '') {
                            allDiaOptions.add(dia)
                        }
                    })
                }
                if (config.left_diameter && Array.isArray(config.left_diameter)) {
                    config.left_diameter.forEach(dia => {
                        if (dia != null && dia !== '') {
                            allDiaOptions.add(dia)
                        }
                    })
                }
            })
            if (allDiaOptions.size > 0) {
                const sortedOptions = Array.from(allDiaOptions).sort((a, b) => {
                    const numA = typeof a === 'string' ? parseFloat(a) : a
                    const numB = typeof b === 'string' ? parseFloat(b) : b
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return numA - numB
                    }
                    return String(a).localeCompare(String(b))
                })
                if (import.meta.env.DEV) {
                    console.log('✅ Using diameter options from spherical configs:', sortedOptions)
                }
                return sortedOptions.map(v => String(v))
            }
        }

        if (formType === 'astigmatism' && astigmatismConfigs.length > 0) {
            const allDiaOptions = new Set<string | number>()
            astigmatismConfigs.forEach(config => {
                if (config.right_diameter && Array.isArray(config.right_diameter)) {
                    config.right_diameter.forEach(dia => {
                        if (dia != null && dia !== '') {
                            allDiaOptions.add(dia)
                        }
                    })
                }
                if (config.left_diameter && Array.isArray(config.left_diameter)) {
                    config.left_diameter.forEach(dia => {
                        if (dia != null && dia !== '') {
                            allDiaOptions.add(dia)
                        }
                    })
                }
            })
            if (allDiaOptions.size > 0) {
                const sortedOptions = Array.from(allDiaOptions).sort((a, b) => {
                    const numA = typeof a === 'string' ? parseFloat(a) : a
                    const numB = typeof b === 'string' ? parseFloat(b) : b
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return numA - numB
                    }
                    return String(a).localeCompare(String(b))
                })
                if (import.meta.env.DEV) {
                    console.log('✅ Using diameter options from astigmatism configs:', sortedOptions)
                }
                return sortedOptions.map(v => String(v))
            }
        }

        // Debug: Log why no options are available (expected when API returns empty configs)
        if (import.meta.env.DEV) {
            console.info('ℹ️ No diameter options available (API returned empty configs - this is expected):', {
                formType,
                configsCount: formType === 'spherical' ? sphericalConfigs.length : astigmatismConfigs.length,
                message: 'Dropdowns will be empty until admin adds configs via API'
            })
        }

        // No fallback - return empty array if no API data
        // All dropdown values must come ONLY from API configs arrays (sphericalConfigs or astigmatismConfigs)
        return []
    }, [contactLensFormConfig, product, isContactLens, selectedConfig, selectedAstigmatismConfig, sphericalConfigs, astigmatismConfigs, isAstigmatismSubSubcategory])

    // Generate cylinder options from astigmatism configs
    const cylinderOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        // Cylinder is only available for astigmatism forms
        if (formType === 'astigmatism') {
            // Use all astigmatism configs to aggregate cylinder options (ONLY from API configs)
            if (astigmatismConfigs.length > 0) {
                const allCylinderValues = new Set<string>()
                astigmatismConfigs.forEach(config => {
                    const rightCylinder = (config.right_cylinder && Array.isArray(config.right_cylinder)) ? config.right_cylinder : []
                    const leftCylinder = (config.left_cylinder && Array.isArray(config.left_cylinder)) ? config.left_cylinder : []
                    rightCylinder.forEach(v => {
                        if (v != null && v !== '') {
                            allCylinderValues.add(String(v))
                        }
                    })
                    leftCylinder.forEach(v => {
                        if (v != null && v !== '') {
                            allCylinderValues.add(String(v))
                        }
                    })
                })
                if (allCylinderValues.size > 0) {
                    const cylinderArray = Array.from(allCylinderValues).sort((a, b) => {
                        const numA = parseFloat(a)
                        const numB = parseFloat(b)
                        if (!isNaN(numA) && !isNaN(numB)) {
                            return numA - numB
                        }
                        return a.localeCompare(b)
                    })
                    if (import.meta.env.DEV) {
                        console.log('✅ Using cylinder options from all astigmatism configs:', cylinderArray)
                    }
                    return cylinderArray
                }
            }

            // Debug: Log why no cylinder options are available (expected when API returns empty configs)
            if (import.meta.env.DEV) {
                console.info('ℹ️ No cylinder options available (API returned empty configs - this is expected):', {
                    astigmatismConfigsCount: astigmatismConfigs.length,
                    message: 'Dropdowns will be empty until admin adds configs via API'
                })
            }
        }

        // No fallback - return empty array if no API data
        // All dropdown values must come from admin-managed API
        return []
    }, [contactLensFormConfig?.formType, selectedAstigmatismConfig, astigmatismConfigs, isAstigmatismSubSubcategory])

    const subCatBaseCurveFallback = useMemo(
        () => (subSubcategoryOptions?.baseCurveOptions || []).map(String),
        [subSubcategoryOptions]
    )
    const subCatDiameterFallback = useMemo(
        () => (subSubcategoryOptions?.diameterOptions || []).map(String),
        [subSubcategoryOptions]
    )

    // Per-eye lists: right column uses only right_* from API; left column only left_*
    const rightBaseCurveOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        return collectPerEyeLensOptions(
            formType,
            'right',
            'bc',
            selectedConfig,
            selectedAstigmatismConfig,
            sphericalConfigs,
            astigmatismConfigs,
            subCatBaseCurveFallback
        )
    }, [
        contactLensFormConfig?.formType,
        isAstigmatismSubSubcategory,
        selectedConfig,
        selectedAstigmatismConfig,
        sphericalConfigs,
        astigmatismConfigs,
        subCatBaseCurveFallback,
    ])

    const leftBaseCurveOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        return collectPerEyeLensOptions(
            formType,
            'left',
            'bc',
            selectedConfig,
            selectedAstigmatismConfig,
            sphericalConfigs,
            astigmatismConfigs,
            subCatBaseCurveFallback
        )
    }, [
        contactLensFormConfig?.formType,
        isAstigmatismSubSubcategory,
        selectedConfig,
        selectedAstigmatismConfig,
        sphericalConfigs,
        astigmatismConfigs,
        subCatBaseCurveFallback,
    ])

    const rightDiameterOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        return collectPerEyeLensOptions(
            formType,
            'right',
            'dia',
            selectedConfig,
            selectedAstigmatismConfig,
            sphericalConfigs,
            astigmatismConfigs,
            subCatDiameterFallback
        )
    }, [
        contactLensFormConfig?.formType,
        isAstigmatismSubSubcategory,
        selectedConfig,
        selectedAstigmatismConfig,
        sphericalConfigs,
        astigmatismConfigs,
        subCatDiameterFallback,
    ])

    const leftDiameterOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        return collectPerEyeLensOptions(
            formType,
            'left',
            'dia',
            selectedConfig,
            selectedAstigmatismConfig,
            sphericalConfigs,
            astigmatismConfigs,
            subCatDiameterFallback
        )
    }, [
        contactLensFormConfig?.formType,
        isAstigmatismSubSubcategory,
        selectedConfig,
        selectedAstigmatismConfig,
        sphericalConfigs,
        astigmatismConfigs,
        subCatDiameterFallback,
    ])

    // Generate quantity options from astigmatism configs
    const quantityOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        // For astigmatism forms, use astigmatism configs
        if (formType === 'astigmatism') {
            if (astigmatismConfigs.length > 0) {
                const allQtyValues = new Set<string>()
                astigmatismConfigs.forEach(config => {
                    const rightQty = (config.right_qty && Array.isArray(config.right_qty)) ? config.right_qty : []
                    const leftQty = (config.left_qty && Array.isArray(config.left_qty)) ? config.left_qty : []
                    rightQty.forEach(v => {
                        if (v != null && v !== '') {
                            allQtyValues.add(String(v))
                        }
                    })
                    leftQty.forEach(v => {
                        if (v != null && v !== '') {
                            allQtyValues.add(String(v))
                        }
                    })
                })
                if (allQtyValues.size > 0) {
                    const qtyArray = Array.from(allQtyValues).sort((a, b) => {
                        const numA = parseFloat(a)
                        const numB = parseFloat(b)
                        if (!isNaN(numA) && !isNaN(numB)) {
                            return numA - numB
                        }
                        return a.localeCompare(b)
                    })
                    if (import.meta.env.DEV) {
                        console.log('✅ Using quantity options from astigmatism configs:', qtyArray)
                    }
                    return qtyArray
                }
            }
        }

        // Spherical: aggregate allowed qty values from all configs (for legacy callers)
        if (formType === 'spherical' && sphericalConfigs.length > 0) {
            const allQtyValues = new Set<string>()
            sphericalConfigs.forEach(config => {
                const rightQty = Array.isArray(config.right_qty) ? config.right_qty : []
                const leftQty = Array.isArray(config.left_qty) ? config.left_qty : []
                rightQty.forEach(v => {
                    if (v != null && v !== '') allQtyValues.add(String(v))
                })
                leftQty.forEach(v => {
                    if (v != null && v !== '') allQtyValues.add(String(v))
                })
            })
            if (allQtyValues.size > 0) {
                return Array.from(allQtyValues).sort((a, b) => {
                    const numA = parseFloat(a)
                    const numB = parseFloat(b)
                    if (!isNaN(numA) && !isNaN(numB)) return numA - numB
                    return a.localeCompare(b)
                })
            }
        }

        return []
    }, [contactLensFormConfig?.formType, astigmatismConfigs, sphericalConfigs, isAstigmatismSubSubcategory])

    /** API max quantity per eye (values in right_qty / left_qty arrays are treated as the ceiling, not an exclusive list). */
    const contactLensRightQtyMaxFromApi = useMemo((): number | null => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        const cfg: SphericalConfig | AstigmatismConfig | null =
            formType === 'astigmatism' ? selectedAstigmatismConfig : selectedConfig
        if (!cfg) return null
        const nums = normalizeLensFieldToStrings(cfg.right_qty as unknown)
            .map(s => parseInt(s, 10))
            .filter(n => !Number.isNaN(n) && n >= 1)
        return nums.length ? Math.max(...nums) : null
    }, [contactLensFormConfig?.formType, isAstigmatismSubSubcategory, selectedConfig, selectedAstigmatismConfig])

    const contactLensLeftQtyMaxFromApi = useMemo((): number | null => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        const cfg: SphericalConfig | AstigmatismConfig | null =
            formType === 'astigmatism' ? selectedAstigmatismConfig : selectedConfig
        if (!cfg) return null
        const nums = normalizeLensFieldToStrings(cfg.left_qty as unknown)
            .map(s => parseInt(s, 10))
            .filter(n => !Number.isNaN(n) && n >= 1)
        return nums.length ? Math.max(...nums) : null
    }, [contactLensFormConfig?.formType, isAstigmatismSubSubcategory, selectedConfig, selectedAstigmatismConfig])

    const contactLensStockQty = useMemo(() => {
        if (product?.stock_quantity != null && Number(product.stock_quantity) > 0) {
            return Number(product.stock_quantity)
        }
        return null
    }, [product?.stock_quantity])

    /** Min of API max and stock when each applies; null = no upper bound (still min 1). */
    const contactLensEffectiveRightQtyMax = useMemo(() => {
        const caps: number[] = []
        if (contactLensRightQtyMaxFromApi != null) caps.push(contactLensRightQtyMaxFromApi)
        if (contactLensStockQty != null) caps.push(contactLensStockQty)
        return caps.length ? Math.min(...caps) : null
    }, [contactLensRightQtyMaxFromApi, contactLensStockQty])

    const contactLensEffectiveLeftQtyMax = useMemo(() => {
        const caps: number[] = []
        if (contactLensLeftQtyMaxFromApi != null) caps.push(contactLensLeftQtyMaxFromApi)
        if (contactLensStockQty != null) caps.push(contactLensStockQty)
        return caps.length ? Math.min(...caps) : null
    }, [contactLensLeftQtyMaxFromApi, contactLensStockQty])

    const contactLensRightQtySelectOptions = useMemo(() => {
        const m = contactLensEffectiveRightQtyMax
        if (m == null) return []
        return Array.from({ length: m }, (_, i) => i + 1)
    }, [contactLensEffectiveRightQtyMax])

    const contactLensLeftQtySelectOptions = useMemo(() => {
        const m = contactLensEffectiveLeftQtyMax
        if (m == null) return []
        return Array.from({ length: m }, (_, i) => i + 1)
    }, [contactLensEffectiveLeftQtyMax])

    // Generate axis options from astigmatism configs
    const axisOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        // Axis is only available for astigmatism forms
        if (formType === 'astigmatism') {
            // Use all astigmatism configs to aggregate axis options (ONLY from API configs)
            if (astigmatismConfigs.length > 0) {
                const allAxisValues = new Set<string>()
                astigmatismConfigs.forEach(config => {
                    const rightAxis = (config.right_axis && Array.isArray(config.right_axis)) ? config.right_axis : []
                    const leftAxis = (config.left_axis && Array.isArray(config.left_axis)) ? config.left_axis : []
                    rightAxis.forEach(v => {
                        if (v != null && v !== '') {
                            allAxisValues.add(String(v))
                        }
                    })
                    leftAxis.forEach(v => {
                        if (v != null && v !== '') {
                            allAxisValues.add(String(v))
                        }
                    })
                })
                if (allAxisValues.size > 0) {
                    const axisArray = Array.from(allAxisValues).sort((a, b) => {
                        const numA = parseFloat(a)
                        const numB = parseFloat(b)
                        if (!isNaN(numA) && !isNaN(numB)) {
                            return numA - numB
                        }
                        return a.localeCompare(b)
                    })
                    if (import.meta.env.DEV) {
                        console.log('✅ Using axis options from all astigmatism configs:', axisArray)
                    }
                    return axisArray
                }
            }

            // Debug: Log why no axis options are available (expected when API returns empty configs)
            if (import.meta.env.DEV) {
                console.info('ℹ️ No axis options available (API returned empty configs - this is expected):', {
                    astigmatismConfigsCount: astigmatismConfigs.length,
                    message: 'Dropdowns will be empty until admin adds configs via API'
                })
            }
        }

        // No fallback - return empty array if no API data
        // All dropdown values must come from admin-managed API
        return []
    }, [contactLensFormConfig?.formType, selectedAstigmatismConfig, astigmatismConfigs, isAstigmatismSubSubcategory])

    // Per-eye power only (no merged right+left list on each side)
    const rightPowerOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        return collectPerEyeLensOptions(
            formType,
            'right',
            'pwr',
            selectedConfig,
            selectedAstigmatismConfig,
            sphericalConfigs,
            astigmatismConfigs,
            []
        )
    }, [
        contactLensFormConfig?.formType,
        isAstigmatismSubSubcategory,
        selectedConfig,
        selectedAstigmatismConfig,
        sphericalConfigs,
        astigmatismConfigs,
    ])

    const leftPowerOptions = useMemo(() => {
        const formType = contactLensFormConfig?.formType || (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')
        return collectPerEyeLensOptions(
            formType,
            'left',
            'pwr',
            selectedConfig,
            selectedAstigmatismConfig,
            sphericalConfigs,
            astigmatismConfigs,
            []
        )
    }, [
        contactLensFormConfig?.formType,
        isAstigmatismSubSubcategory,
        selectedConfig,
        selectedAstigmatismConfig,
        sphericalConfigs,
        astigmatismConfigs,
    ])

    // Defaults from selected config (first value per array) — BC, DIA, and power
    const fixedBaseCurveAndDiameter = useMemo(() => {
        const currentConfig = selectedConfig || selectedAstigmatismConfig
        if (!currentConfig) {
            return {
                right_base_curve: '00.00',
                right_diameter: '00.00',
                left_base_curve: '00.00',
                left_diameter: '00.00',
                right_power: '00.00',
                left_power: '00.00',
            }
        }

        const getFirstValue = (field: unknown): string => {
            const vals = normalizeLensFieldToStrings(field)
            if (vals.length === 0) return '00.00'
            return vals[0]
        }

        return {
            right_base_curve: getFirstValue(currentConfig.right_base_curve),
            right_diameter: getFirstValue(currentConfig.right_diameter),
            left_base_curve: getFirstValue(currentConfig.left_base_curve),
            left_diameter: getFirstValue(currentConfig.left_diameter),
            right_power: getFirstValue((currentConfig as { right_power?: unknown }).right_power),
            left_power: getFirstValue((currentConfig as { left_power?: unknown }).left_power),
        }
    }, [selectedConfig, selectedAstigmatismConfig])

    useEffect(() => {
        if (!isContactLens) return

        const currentConfig = selectedConfig || selectedAstigmatismConfig
        if (currentConfig) {
            setContactLensFormData(prev => ({
                ...prev,
                right_base_curve: fixedBaseCurveAndDiameter.right_base_curve,
                right_diameter: fixedBaseCurveAndDiameter.right_diameter,
                left_base_curve: fixedBaseCurveAndDiameter.left_base_curve,
                left_diameter: fixedBaseCurveAndDiameter.left_diameter,
                right_power: fixedBaseCurveAndDiameter.right_power,
                left_power: fixedBaseCurveAndDiameter.left_power,
            }))
        }
    }, [fixedBaseCurveAndDiameter, selectedConfig, selectedAstigmatismConfig, isContactLens])

    // Clamp per-eye qty to 1..effective max when API and/or stock impose a ceiling (before paint to avoid wrong select value)
    useLayoutEffect(() => {
        if (!isContactLens) return
        const rMax = contactLensEffectiveRightQtyMax
        const lMax = contactLensEffectiveLeftQtyMax
        if (rMax == null && lMax == null) return

        setContactLensFormData(prev => {
            let rq = prev.right_qty
            let lq = prev.left_qty
            if (rMax != null) {
                rq = Math.min(Math.max(rq < 1 ? 1 : rq, 1), rMax)
            }
            if (lMax != null) {
                lq = Math.min(Math.max(lq < 1 ? 1 : lq, 1), lMax)
            }
            if (rq === prev.right_qty && lq === prev.left_qty) return prev
            return { ...prev, right_qty: rq, left_qty: lq }
        })
    }, [isContactLens, contactLensEffectiveRightQtyMax, contactLensEffectiveLeftQtyMax])

    // Initialize contact lens form when product loads
    useEffect(() => {
        if (!product?.id) return

        const currentProductId = product.id

        // Only initialize once per product ID
        if (formInitializedRef.current === currentProductId) return

        // Check if it's a contact lens
        // Use the memoized isContactLens value instead of redefining
        if (isContactLens) {
            // Form initialization - all data comes from API (formFields, dropdownValues, Spherical configs)
            // No product-specific options or dummy data
            formInitializedRef.current = currentProductId
            lastProductIdRef.current = currentProductId
        } else {
            // Reset refs if not a contact lens
            if (formInitializedRef.current !== null) {
                formInitializedRef.current = null
                lastProductIdRef.current = null
            }
        }
    }, [product?.id, product?.name])

    // Memoize product price to prevent recalculation
    const productBasePrice = useMemo(() => {
        if (!product) return 0
        return product.sale_price && product.sale_price < product.price
            ? Number(product.sale_price)
            : Number(product.price || 0)
    }, [product])

    // Get unit-based pricing from product or calculate based on multipliers
    const getUnitPrice = useMemo(() => {
        if (!product) {
            return () => productBasePrice
        }
        const p = product as any

        // Check if API provides unit-specific prices
        const boxPrice = p.box_price || null
        const packPrice = p.pack_price || null

        // Return function that calculates price based on unit
        return (unit: string) => {
            if (unit === 'unit') {
                return productBasePrice
            } else if (unit === 'box' && boxPrice) {
                return Number(boxPrice)
            } else if (unit === 'pack' && packPrice) {
                return Number(packPrice)
            } else {
                // Calculate based on multipliers (box = 6x, pack = 12x)
                const multipliers: Record<string, number> = {
                    unit: 1,
                    box: 6,
                    pack: 12
                }
                return productBasePrice * (multipliers[unit] || 1)
            }
        }
    }, [product, productBasePrice])

    // Memoize total calculation to prevent recalculation on every render
    // Now includes unit-based pricing
    const calculateContactLensTotal = useMemo(() => {
        if (productBasePrice === 0) {
            return 0
        }

        // Power required per enabled eye only
        if (
            (rightEyeEnabled && !contactLensFormData.right_power) ||
            (leftEyeEnabled && !contactLensFormData.left_power)
        ) {
            return 0
        }

        // Pack price: merged map (same as pack buttons) → selected config → fetched unitPrice → base
        const currentConfig = selectedConfig || selectedAstigmatismConfig
        let pricePerPack = 0

        const mergedPackPrice =
            selectedUnit != null
                ? parseOptionalProductMoney(contactLensPackResolution.allUnitPrices[String(selectedUnit)])
                : null

        if (selectedUnit && mergedPackPrice != null) {
            pricePerPack = mergedPackPrice
        } else if (selectedUnit && currentConfig && (currentConfig as any).unit_prices) {
            const configUnitPrice = parseOptionalProductMoney(
                (currentConfig as any).unit_prices[String(selectedUnit)]
            )
            if (configUnitPrice != null) {
                pricePerPack = configUnitPrice
            } else if (unitPrice !== null) {
                pricePerPack = unitPrice
            } else {
                pricePerPack = getUnitPrice(contactLensFormData.unit)
            }
        } else if (unitPrice !== null) {
            pricePerPack = unitPrice
        } else {
            pricePerPack = getUnitPrice(contactLensFormData.unit)
        }

        // Calculate total: unit price (pack price) - quantity does NOT affect price
        // Example: Unit 30 pack = €9.00 → Total = €9.00 (regardless of qty)
        // Note: Price is based on unit selection only, quantity is independent
        return pricePerPack
    }, [
        productBasePrice,
        contactLensFormData.right_power,
        contactLensFormData.left_power,
        contactLensFormData.unit,
        unitPrice,
        selectedUnit,
        selectedConfig,
        selectedAstigmatismConfig,
        contactLensPackResolution,
        getUnitPrice,
        rightEyeEnabled,
        leftEyeEnabled
        // Note: Price updates when:
        // 1. Unit is selected (selectedUnit changes) → unit price changes
        // 2. Qty changes (right_qty/left_qty changes) → total = unit_price * qty changes
    ])

    // Helper function to check if product (or selected size/variant) is out of stock
    // Products with stock 0 stay visible; Add to Cart is disabled instead.
    const isProductOutOfStock = useMemo(() => {
        if (!product) return false

        // Selected color with its own stock takes priority (frames / sunglasses)
        if (selectedColorVariant && (selectedColorVariant as any).stock_quantity != null) {
            return isOutOfStock(selectedColorVariant as any)
        }

        // Selected MM caliber with its own stock_quantity takes priority for frames
        if (selectedCaliber && selectedCaliber.stock_quantity != null && selectedCaliber.stock_quantity !== undefined) {
            if (isOutOfStock(selectedCaliber)) return true
        }

        // Contact lenses: product-level stock only (configs are prescriptions, not inventory rows)
        if (isContactLens) {
            return isOutOfStock(product as any)
        }

        // Eye hygiene / size-volume variants
        const p = product as any
        const variantsArray = fetchedVariants.length > 0
            ? fetchedVariants
            : (p.sizeVolumeVariants || p.size_volume_variants || [])
        const hasVariants = variantsArray && Array.isArray(variantsArray) && variantsArray.length > 0

        if (hasVariants && selectedSizeVolumeVariant) {
            return isOutOfStock(selectedSizeVolumeVariant)
        }

        if (hasVariants && !selectedSizeVolumeVariant) {
            const hasInStockVariant = variantsArray.some((variant: any) => !isOutOfStock(variant))
            return !hasInStockVariant
        }

        if (selectedEyeHygieneVariant && (selectedEyeHygieneVariant as any).stock_quantity != null) {
            return isOutOfStock(selectedEyeHygieneVariant as any)
        }

        return isOutOfStock(product as any)
    }, [product, isContactLens, fetchedVariants, selectedSizeVolumeVariant, selectedEyeHygieneVariant, selectedCaliber, selectedColorVariant, isEyeHygiene])

    // Debug: Log when selected variant changes (for development)
    useEffect(() => {
        if (import.meta.env.DEV && selectedSizeVolumeVariant && isEyeHygiene) {
            console.log('🔄 [Eye Hygiene] Variant changed:', {
                variantId: selectedSizeVolumeVariant.id,
                sizeVolume: selectedSizeVolumeVariant.size_volume,
                packType: selectedSizeVolumeVariant.pack_type,
                price: selectedSizeVolumeVariant.price,
                hasImages: !!((selectedSizeVolumeVariant as any).images && (selectedSizeVolumeVariant as any).images.length > 0),
                imageCount: (selectedSizeVolumeVariant as any).images?.length || 0,
                hasImageUrl: !!selectedSizeVolumeVariant.image_url,
                imageUrl: selectedSizeVolumeVariant.image_url
            })
        }
    }, [selectedSizeVolumeVariant, isEyeHygiene])

    // Debug: Log when image index changes (for development)
    useEffect(() => {
        if (import.meta.env.DEV && isEyeHygiene && selectedSizeVolumeVariant) {
            console.log('🔄 [Eye Hygiene] Image index changed:', {
                imageIndex: selectedImageIndex,
                variantId: selectedSizeVolumeVariant.id,
                sizeVolume: selectedSizeVolumeVariant.size_volume
            })
        }
    }, [selectedImageIndex, isEyeHygiene, selectedSizeVolumeVariant])

    // Handler for caliber change
    const handleCaliberChange = (mm: number | string) => {
        // Size selection only: never touches the gallery or the image the user is viewing.
        const mmStr = mm.toString();
        const matchingCaliber = productCalibers.find((c) =>
            String(c.mm) === mmStr && String(c.dimension || 'calibro').toLowerCase() === 'calibro'
        )
        setSelectedCaliber(matchingCaliber || null)
        // Update linked ponte (bridge) and asta (temple) from the selected caliber
        if (matchingCaliber) {
            // Populate available ponte/asta options from the caliber's arrays (handles array or comma-string)
            const bridges = parseMmValues(matchingCaliber.bridge_widths ?? matchingCaliber.bridge_width)
            const temples = parseMmValues(matchingCaliber.temple_lengths ?? matchingCaliber.temple_length)
            setSelectedPonte(bridges[0] || '')
            setSelectedAsta(temples[0] || '')
            setPonteOptions(bridges)
            setAstaOptions(temples)
        } else {
            setSelectedPonte('')
            setSelectedAsta('')
            setPonteOptions([])
            setAstaOptions([])
        }
    }

    // Handler for eye hygiene variant change
    const handleEyeHygieneVariantChange = (variantId: number) => {
        const matchingVariant = productEyeHygieneVariants.find(v => v.id === variantId)
        if (matchingVariant) {
            setSelectedEyeHygieneVariant(matchingVariant)
            setSelectedImageIndex(0) // Reset image index to show variant's image
            setIsManuallySelectingImage(false) // Reset manual selection flag
        } else {
            setSelectedEyeHygieneVariant(null)
            setSelectedImageIndex(0) // Reset image index
            setIsManuallySelectingImage(false) // Reset manual selection flag
        }
    }

    // Don't automatically reset image index when caliber changes
    // User should be able to see product image first and only see caliber image when explicitly selected

    // Reset image index when eye hygiene variant changes to show variant-specific image
    useEffect(() => {
        if (selectedEyeHygieneVariant) {
            setSelectedImageIndex(0)
        }
    }, [selectedEyeHygieneVariant])

    /** Resolve a gallery URL from pack unit_images (must not use product.image — that hid pack photos). */
    const imageUrlFromStringList = (urls: string[], index: number): string => {
        return getGalleryImageUrlFromList(urls, index)
    }

    // Helper function to get the variant-specific image URL (supports color, unit, ML variants, caliber, and eye hygiene variants)
    const getPackImagesForSelectedUnit = (): string[] => {
        if (selectedUnit == null) return []
        if (unitImages.length > 0) return unitImages
        const fromResolution = contactLensPackResolution.allUnitImages[String(selectedUnit)]
        if (fromResolution?.length) return fromResolution
        const currentConfig = selectedConfig || selectedAstigmatismConfig
        const fromConfig = getUnitImagesFromConfig(currentConfig, selectedUnit)
        if (fromConfig.length > 0) return fromConfig
        const allConfigs = isAstigmatismSubSubcategory ? astigmatismConfigs : sphericalConfigs
        for (const cfg of allConfigs) {
            const imgs = getUnitImagesFromConfig(cfg, selectedUnit)
            if (imgs.length > 0) return imgs
        }
        if (currentConfig) {
            const configGallery = parseProductImagesArray({
                images: (currentConfig as Record<string, unknown>).images,
            } as Product)
            if (configGallery.length > 0) return configGallery
        }
        return []
    }

    const getVariantSpecificImageUrl = (product: Product, imageIndex: number = 0): string => {
        // Priority 1: Pack unit images when a pack size is selected (contact lenses + eye hygiene)
        const packImages = getPackImagesForSelectedUnit()
        if (selectedUnit != null && packImages.length > 0) {
            return imageUrlFromStringList(packImages, imageIndex)
        }
        if (!isContactLens && unitImages.length > 0 && imageIndex < unitImages.length) {
            return unitImages[imageIndex]
        }

        // Priority 2: Default gallery — skip when a contact-lens pack is selected (avoid color gallery overriding pack)
        const contactLensPackSelected = isContactLens && selectedUnit != null
        // Caliber is a size option only, so it never affects which image is shown here.
        if (
            !contactLensPackSelected &&
            !isManuallySelectingImage &&
            !selectedEyeHygieneVariant &&
            !selectedColor
        ) {
            return getProductImageUrl(product, imageIndex)
        }

        // Priority 3: Use eye hygiene variant-specific images if variant is selected
        if (selectedEyeHygieneVariant) {
            let variantImageUrl = selectedEyeHygieneVariant.image_url || selectedEyeHygieneVariant.image || '';
            
            console.log('[ProductDetail] Eye hygiene variant image processing:', {
                variant_id: selectedEyeHygieneVariant.id,
                variant_name: selectedEyeHygieneVariant.name,
                image_url: selectedEyeHygieneVariant.image_url,
                image: selectedEyeHygieneVariant.image,
                is_blob: variantImageUrl?.startsWith('blob:'),
                is_3d_glasses: variantImageUrl?.includes('3d-glasses.png')
            });
            
            // Handle blob URLs and problematic images
            if (variantImageUrl && !variantImageUrl.startsWith('blob:') && !variantImageUrl.includes('3d-glasses.png')) {
                return variantImageUrl;
            } else {
                // Use fallback for eye hygiene variants
                console.log('[ProductDetail] Using fallback for eye hygiene variant image');
                return '/assets/images/frame1.png';
            }
        }

        // Priority 4: Use eye hygiene size/volume variant-specific images if variant is selected
        if (isEyeHygiene && selectedSizeVolumeVariant) {
            return getVariantImageUrl(product, selectedSizeVolumeVariant as any, imageIndex)
        }

        // When a pack is selected but has no dedicated images, keep the main product gallery (not color override)
        if (isContactLens && selectedUnit != null) {
            return getContactLensMainGalleryImageUrl(product, imageIndex)
        }

        // Priority 5: Use color-specific images if color is selected (prepend main product images so the primary photo stays in the gallery)
        if (selectedColor) {
            const p = product as any

            const mainUrls: string[] = []
            if (p.images) {
                if (typeof p.images === 'string') {
                    try {
                        const parsed = JSON.parse(p.images)
                        if (Array.isArray(parsed)) mainUrls.push(...parsed.filter(Boolean))
                        else if (parsed) mainUrls.push(String(parsed))
                    } catch {
                        if (p.images.trim()) mainUrls.push(p.images)
                    }
                } else if (Array.isArray(p.images)) {
                    mainUrls.push(...p.images.filter(Boolean))
                }
            }
            const mergeUnique = (base: string[], extra: string[]) => {
                const out = [...base.filter(Boolean)]
                extra.filter(Boolean).forEach((u) => {
                    if (!out.includes(u)) out.push(u)
                })
                return out
            }

            let colorUrls: string[] = []
            if (p.colors && Array.isArray(p.colors)) {
                const colorData = p.colors.find((c: any) =>
                    contactLensColorEntryMatches(selectedColor, c as Record<string, unknown>)
                )
                if (colorData) {
                    if (colorData.images && Array.isArray(colorData.images) && colorData.images.length > 0) {
                        colorUrls = colorData.images.filter(Boolean)
                    } else if (typeof colorData.image === 'string' && colorData.image.trim()) {
                        colorUrls = [colorData.image.trim()]
                    }
                }
            }
            if (!colorUrls.length && product.color_images) {
                const colorImage = product.color_images.find((ci: any) =>
                    contactLensColorEntryMatches(selectedColor, ci as Record<string, unknown>)
                )
                if (colorImage) {
                    if (colorImage.images && Array.isArray(colorImage.images) && colorImage.images.length > 0) {
                        colorUrls = colorImage.images.filter(Boolean)
                    } else if (typeof (colorImage as any).image === 'string' && String((colorImage as any).image).trim()) {
                        colorUrls = [String((colorImage as any).image).trim()]
                    }
                }
            }
            // Color click: show that color's picture(s). Sidebar keeps normal product images only.
            if (colorUrls.length > 0) {
                if (colorUrls[imageIndex]) return colorUrls[imageIndex]
                return colorUrls[0]
            }
        }

        // Priority 6: Check if product has multiple images in the images array and use the index
        if (product.images) {
            let imagesArray: string[] = []
            if (typeof product.images === 'string') {
                try {
                    imagesArray = JSON.parse(product.images)
                } catch (e) {
                    imagesArray = [product.images]
                }
            } else if (Array.isArray(product.images)) {
                imagesArray = product.images
            }
            
            // If we have multiple images and the index is valid, use the indexed image
            if (imagesArray.length > 0 && imageIndex < imagesArray.length) {
                return imagesArray[imageIndex]
            }
        }

        // Fallback to regular product image
        return getProductImageUrl(product, imageIndex)
    }

    // Helper function to get the color-specific image URL (with unit images support) - DEPRECATED, use getVariantSpecificImageUrl
    const getColorSpecificImageUrl = (product: Product, imageIndex: number = 0): string => {
        return getVariantSpecificImageUrl(product, imageIndex)
    }


    // Handle configuration selection


    const handleContactLensFieldChange = (field: keyof ContactLensFormData, value: string | number) => {
        // Prevent manual changes to fixed Base Curve and Diameter values (set by admin)
        const fixedFields: (keyof ContactLensFormData)[] = ['right_base_curve', 'right_diameter', 'left_base_curve', 'left_diameter']
        if (fixedFields.includes(field)) {
            if (import.meta.env.DEV) {
                console.warn('⚠️ Attempted to change fixed field:', field, '- This value is set by admin and cannot be changed')
            }
            return // Ignore changes to fixed fields
        }

        if (field === 'right_qty' || field === 'left_qty') {
            const num = typeof value === 'number' ? value : parseInt(String(value), 10)
            if (!Number.isFinite(num)) return
            const effMax =
                field === 'right_qty' ? contactLensEffectiveRightQtyMax : contactLensEffectiveLeftQtyMax
            if (num < 1) {
                setContactLensErrors(prev => ({
                    ...prev,
                    [field]: 'Quantity must be at least 1',
                }))
                return
            }
            if (effMax != null && num > effMax) {
                setContactLensErrors(prev => ({
                    ...prev,
                    [field]: `Maximum quantity is ${effMax}.`,
                }))
                return
            }
        }

        setContactLensFormData(prev => ({ ...prev, [field]: value }))

        // Debug: Log unit changes in development
        if (import.meta.env.DEV && field === 'unit') {
            console.log('🔍 Unit Selection Changed:', {
                unit: value,
                productId: product?.id,
                productName: product?.name
            })
        }

        if (contactLensErrors[field]) {
            setContactLensErrors(prev => {
                const newErrors = { ...prev }
                delete newErrors[field]
                return newErrors
            })
        }
    }

    // Auto-select first available unit when pack list / config changes (same list as "Choose Pack Size").
    // Uses functional setState so we do not depend on selectedUnit and clearing selection is not immediately undone.
    useEffect(() => {
        if (!isContactLens) {
            setSelectedUnit(null)
            return
        }
        const { availableUnits } = contactLensPackResolution
        if (availableUnits.length > 0) {
            setSelectedUnit((prev) => {
                if (!prev || !availableUnits.includes(prev)) {
                    if (import.meta.env.DEV) {
                        console.log('✅ Auto-selected first available unit:', availableUnits[0])
                    }
                    return availableUnits[0]
                }
                return prev
            })
        } else {
            setSelectedUnit(null)
        }
    }, [isContactLens, contactLensPackResolution])

    // Update unit price and images when selected unit changes (independent from qty)
    useEffect(() => {
        const currentConfig = selectedConfig || selectedAstigmatismConfig
        if (!currentConfig || !isContactLens || !selectedUnit) {
            setUnitPrice(null)
            setUnitImages([])
            return
        }

        let cancelled = false

        const run = async () => {
            const unitKey = String(selectedUnit)
            const rawPrice = (currentConfig as Record<string, unknown>).unit_prices as Record<string, unknown> | undefined
            const priceFromConfig =
                parseOptionalProductMoney(rawPrice?.[unitKey]) ??
                parseOptionalProductMoney(contactLensPackResolution.allUnitPrices[unitKey])

            let imagesFromConfig =
                contactLensPackResolution.allUnitImages[unitKey] ||
                getUnitImagesFromConfig(currentConfig, selectedUnit)
            if (!imagesFromConfig.length) {
                const allConfigs = isAstigmatismSubSubcategory ? astigmatismConfigs : sphericalConfigs
                for (const cfg of allConfigs) {
                    const imgs = getUnitImagesFromConfig(cfg, selectedUnit)
                    if (imgs.length > 0) {
                        imagesFromConfig = imgs
                        break
                    }
                }
            }

            // Avoid showing the previous pack's image while loading the new pack
            if (!cancelled) {
                setUnitImages(imagesFromConfig.length > 0 ? imagesFromConfig : [])
            }

            if (priceFromConfig != null) {
                if (!cancelled) setUnitPrice(priceFromConfig)
            }

            const needFetchPrice = priceFromConfig == null

            if (!cancelled) setLoadingUnitData(true)
            try {
                const unitData = await getUnitPriceAndImages(currentConfig.id, selectedUnit)
                if (cancelled) return
                if (unitData?.data) {
                    if (needFetchPrice && unitData.data.price != null) {
                        setUnitPrice(Number(unitData.data.price))
                    } else if (unitData.data.price != null) {
                        setUnitPrice(Number(unitData.data.price))
                    }
                    if (unitData.data.images?.length) {
                        setUnitImages(unitData.data.images)
                    }
                } else {
                    if (needFetchPrice) setUnitPrice(null)
                }
            } catch (error) {
                if (!cancelled) {
                    console.error('Error fetching unit price/images:', error)
                    if (needFetchPrice) setUnitPrice(null)
                }
            } finally {
                if (!cancelled) setLoadingUnitData(false)
            }
        }

        void run()
        return () => {
            cancelled = true
            setLoadingUnitData(false)
        }
    }, [
        selectedConfig,
        selectedAstigmatismConfig,
        selectedUnit,
        isContactLens,
        contactLensPackResolution,
        isAstigmatismSubSubcategory,
        sphericalConfigs,
        astigmatismConfigs,
    ])

    // When pack size or its images change, show the first image of that pack
    useEffect(() => {
        if (!isContactLens || selectedUnit == null) return
        const packImgs =
            unitImages.length > 0
                ? unitImages
                : contactLensPackResolution.allUnitImages[String(selectedUnit)] || []
        if (packImgs.length === 0) return
        setSelectedImageIndex(0)
        setIsManuallySelectingImage(false)
    }, [isContactLens, selectedUnit, unitImages, contactLensPackResolution.allUnitImages])

    // NOW we can do conditional returns AFTER all hooks have been called
    if (loading) {
        return (
            <div className="bg-white min-h-screen product-detail-container">
                <Navbar />
                <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
                    <div className="animate-pulse grid gap-8 lg:grid-cols-2 lg:gap-12">
                        <div className="aspect-square max-w-xl rounded-2xl bg-slate-200/90" />
                        <div className="space-y-4">
                            <div className="h-9 w-3/4 rounded-lg bg-slate-200/90" />
                            <div className="h-6 w-1/4 rounded bg-slate-100" />
                            <div className="h-24 rounded-xl bg-slate-100" />
                            <div className="h-12 w-full max-w-xs rounded-xl bg-slate-200/80" />
                        </div>
                    </div>
                </div>
                <Footer />
            </div>
        )
    }

    if (!product) {
        return (
            <div className="bg-white min-h-screen product-detail-container">
                <Navbar />
                <div className="flex items-center justify-center min-h-[60vh]">
                    <div className="text-center">
                        <h1 className="text-2xl font-bold text-gray-900 mb-4">{t('shop.productNotFound')}</h1>
                        <Link to="/shop" className="text-blue-600 hover:text-blue-700">
                            {t('shop.returnToShop')}
                        </Link>
                    </div>
                </div>
                <Footer />
            </div>
        )
    }


    const validateContactLensForm = (): boolean => {
        // Don't allow adding to cart if out of stock
        if (isProductOutOfStock) {
            alert(t('shop.outOfStockAlert'))
            return false
        }

        // Determine form type from config or subcategory
        const formType = contactLensFormConfig?.formType ||
            (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        const newErrors: Record<string, string> = {}

        if (!rightEyeEnabled && !leftEyeEnabled) {
            newErrors.right_power = t('shop.contactLensSelectOneEye', 'Select at least one eye (right and/or left).')
        }

        // Pack size required when product has multiple pack options (price depends on selection)
        if (contactLensPackResolution.availableUnits.length > 0 && selectedUnit == null) {
            newErrors.selected_unit = t(
                'shop.contactLensSelectPack',
                'Please select a pack size before adding to cart.'
            )
        }

        // Power required only for enabled eyes
        if (rightEyeEnabled && !contactLensFormData.right_power) {
            newErrors.right_power = 'Power is required for right eye'
        }

        if (leftEyeEnabled && !contactLensFormData.left_power) {
            newErrors.left_power = 'Power is required for left eye'
        }

        // For Astigmatism forms, cylinder and axis only for enabled eyes
        if (formType === 'astigmatism') {
            if (rightEyeEnabled) {
                if (!contactLensFormData.right_cylinder) {
                    newErrors.right_cylinder = 'Cylinder is required for right eye'
                }
                if (!contactLensFormData.right_axis) {
                    newErrors.right_axis = 'Axis is required for right eye'
                }
            }
            if (leftEyeEnabled) {
                if (!contactLensFormData.left_cylinder) {
                    newErrors.left_cylinder = 'Cylinder is required for left eye'
                }
                if (!contactLensFormData.left_axis) {
                    newErrors.left_axis = 'Axis is required for left eye'
                }
            }
        }

        if (rightEyeEnabled) {
            if (contactLensFormData.right_qty < 1) {
                newErrors.right_qty = 'Quantity must be at least 1'
            } else if (
                contactLensEffectiveRightQtyMax != null &&
                contactLensFormData.right_qty > contactLensEffectiveRightQtyMax
            ) {
                newErrors.right_qty = `Maximum quantity is ${contactLensEffectiveRightQtyMax}.`
            }
        }

        if (leftEyeEnabled) {
            if (contactLensFormData.left_qty < 1) {
                newErrors.left_qty = 'Quantity must be at least 1'
            } else if (
                contactLensEffectiveLeftQtyMax != null &&
                contactLensFormData.left_qty > contactLensEffectiveLeftQtyMax
            ) {
                newErrors.left_qty = `Maximum quantity is ${contactLensEffectiveLeftQtyMax}.`
            }
        }

        setContactLensErrors(newErrors)
        return Object.keys(newErrors).length === 0
    }

    const handleAddToCart = async () => {
        if (!product) return
        if (standardAddToCartLockRef.current) return

        if (isProductOutOfStock) {
            alert(t('shop.outOfStockAlert', 'Questo articolo è esaurito e non può essere ordinato.'))
            return
        }

        // Frames/sunglasses with color variants: color is required
        const p = product as any
        const hasColorVariants =
            (Array.isArray(p.colors) && p.colors.length > 0) ||
            (Array.isArray(product.color_images) && product.color_images.length > 0)
        // Color is optional (click again to clear). When selected, enforce that colour's stock.
        if (hasColorVariants && selectedColor && !isContactLens && !isEyeHygiene && !isAccessory) {
            const colorStock = (selectedColorVariant as any)?.stock_quantity
            if (colorStock != null && Number(colorStock) <= 0) {
                alert(t('shop.colorOutOfStock', 'Il colore selezionato è esaurito.'))
                return
            }
            if ((selectedColorVariant as any)?.stock_status === 'out_of_stock') {
                alert(t('shop.colorOutOfStock', 'Il colore selezionato è esaurito.'))
                return
            }
            const qtyWanted = Math.max(1, Math.floor(Number(quantity) || 1))
            if (colorStock != null && qtyWanted > Number(colorStock)) {
                alert(
                    t('shop.colorStockLimit', 'Disponibili solo {{count}} pezzi per questo colore.', {
                        count: Number(colorStock),
                    })
                )
                return
            }
        }

        // Check if product has variants (new approach) - prioritize fetched variants, then check product object
        const variantsArray = fetchedVariants.length > 0
            ? fetchedVariants
            : (p.sizeVolumeVariants || p.size_volume_variants || [])
        const hasVariants = variantsArray && Array.isArray(variantsArray) && variantsArray.length > 0

        // Size/volume dropdown (90ml, 300ml, etc.) takes priority over named eye-hygiene variant cards
        const useSizeVolumeForCart = Boolean(
            isEyeHygiene && selectedSizeVolumeVariant?.id != null && hasVariants
        )
        const useNamedEyeHygieneVariant = Boolean(
            isEyeHygiene &&
                productEyeHygieneVariants.length > 0 &&
                !useSizeVolumeForCart
        )

        // Validate Eye Hygiene form if it's an Eye Hygiene product
        if (isEyeHygiene) {
            if (useNamedEyeHygieneVariant) {
                if (!selectedEyeHygieneVariant) {
                    alert('Please select a variant')
                    return
                }
            } else if (hasVariants) {
                // Size/volume variant validation
                if (!selectedSizeVolumeVariant) {
                    alert('Please select a Capacity option')
                    return
                }
                if (isOutOfStock(selectedSizeVolumeVariant)) {
                    alert('Selected variant is out of stock')
                    return
                }
                const qtyToAdd = Math.max(1, Math.floor(Number(variantQuantityRef.current) || 1))
                if (qtyToAdd < 1) {
                    alert('Please enter a valid quantity')
                    return
                }
                const variantStock = selectedSizeVolumeVariant.stock_quantity
                if (variantStock > 0 && qtyToAdd > variantStock) {
                    alert(`Only ${variantStock} available in stock for this size`)
                    return
                }
            } else {
                // Legacy form-based validation (for products without variants)
                if (eyeHygieneOptions.size_volume.length > 0 && !eyeHygieneFormData.size_volume) {
                    alert('Please select Capacity')
                    return
                }
                if (eyeHygieneOptions.pack_type.length > 0 && !eyeHygieneFormData.pack_type) {
                    alert('Please select Pack Type')
                    return
                }
                if (eyeHygieneFormData.quantity < 1) {
                    alert('Please enter a valid quantity')
                    return
                }
            }
        }

        standardAddToCartLockRef.current = true
        try {
            // Size/volume UI uses variantQuantityRef; legacy eye hygiene uses eyeHygieneFormData.quantity
            const productQuantity = (() => {
                if (isAccessory) {
                    const stockCap = Number(product.stock_quantity)
                    const qty = Math.max(1, Math.floor(Number(accessoryQuantity) || 1))
                    if (Number.isFinite(stockCap) && stockCap > 0) return Math.min(qty, stockCap)
                    return qty
                }
                if (isEyeHygiene && selectedSizeVolumeVariant) {
                    return Math.max(1, Math.floor(Number(variantQuantityRef.current) || 1))
                }
                if (isEyeHygiene) {
                    return Math.max(1, Math.floor(Number(eyeHygieneFormData.quantity) || 1))
                }
                if (hasVariants && selectedSizeVolumeVariant) {
                    return Math.max(1, Math.floor(Number(variantQuantityRef.current) || 1))
                }
                return Math.max(1, Math.floor(Number(quantity) || 1))
            })()
            const productInStock = hasVariants && selectedSizeVolumeVariant
                ? (selectedSizeVolumeVariant.stock_status === 'in_stock' && selectedSizeVolumeVariant.stock_quantity > 0)
                : (product.in_stock || false)

            const cartProduct = {
                id: product.id || 0,
                name: product.name || '',
                brand: getShopProductBrandLabel(product) || '',
                category: product.category?.slug || 'eyeglasses',
                product_type: (product as any).product_type,
                price: displayPrice || 0,
                image: getVariantSpecificImageUrl(product, selectedImageIndex), // Use variant-specific image (supports caliber images)
                description: product.description || '',
                inStock: productInStock,
                rating: product.rating ? Number(product.rating) : undefined,
                quantity: productQuantity,
                frame_material: selectedFrameMaterial || undefined, // Include selected frame material (single)
                lens_type: selectedLensType || undefined, // Include selected lens type (single)
                lens_color: selectedLensColor || undefined,
                selectedColor: selectedColor || undefined, // Store selected color for reference
                // Eye Hygiene specific fields (legacy - for backward compatibility)
                ...(isEyeHygiene && !hasVariants && {
                    size_volume: eyeHygieneFormData.size_volume || undefined,
                    pack_type: eyeHygieneFormData.pack_type || undefined
                }),
                // Variant-specific fields (new)
                ...(hasVariants && selectedSizeVolumeVariant && {
                    size_volume: selectedSizeVolumeVariant.size_volume,
                    pack_type: selectedSizeVolumeVariant.pack_type || undefined,
                    size_volume_variant_id: selectedSizeVolumeVariant.id
                })
            }

            // Logged-in only (guests are redirected above). One addItemToCart with full quantity, then sync —
            // do not loop addToCart: CartContext would call the API once per iteration with quantity 1.
            let colorValue = selectedColor
            if (selectedColorVariant) {
                const variant = selectedColorVariant as any
                colorValue = variant.value || variant.hexCode || variant.color || selectedColor
            }

            const useEyeHygieneForCart = useNamedEyeHygieneVariant && selectedEyeHygieneVariant

            const resolvedCalibro =
                selectedCalibro ||
                (selectedCaliber?.mm != null ? String(selectedCaliber.mm) : '') ||
                ''
            const productModelCode =
                (cartProduct as any).model_code ||
                (cartProduct as any).model_name ||
                (product as any)?.model_code ||
                (product as any)?.model_name ||
                ''

            const cartRequest: AddToCartRequest = {
                product_id: cartProduct.id,
                quantity: productQuantity,
                selected_color: colorValue || undefined,
                selected_mm_caliber: resolvedCalibro || undefined,
                ...(useEyeHygieneForCart && {
                    selected_variant_id: `eye_hygiene_${selectedEyeHygieneVariant!.id}`,
                    variant_type: 'eye_hygiene' as const,
                    eye_hygiene_variant_id: selectedEyeHygieneVariant!.id,
                }),
                ...(selectedSizeVolumeVariant?.id != null && {
                    selected_variant_id: `size_volume_${selectedSizeVolumeVariant.id}`,
                    variant_type: 'size_volume' as const,
                    size_volume_variant_id: selectedSizeVolumeVariant.id,
                }),
                customization: {
                    frame_material: cartProduct.frame_material,
                    color: colorValue || undefined,
                    lens_color: selectedLensColor || undefined,
                    ...(productModelCode && {
                        model_code: String(productModelCode),
                        model_name: String(productModelCode),
                    }),
                    ...(resolvedCalibro && {
                        selected_mm_caliber: resolvedCalibro,
                        lens_width: resolvedCalibro,
                        calibro: resolvedCalibro,
                    }),
                    ...(selectedPonte && { bridge_width: selectedPonte, ponte: selectedPonte }),
                    ...(selectedAsta && { temple_length: selectedAsta, asta: selectedAsta }),
                    ...(selectedColor || selectedColorVariant ? {
                        selected_color: colorValue || selectedColor || undefined,
                        hex_code: (selectedColorVariant as any)?.hexCode || colorValue || selectedColor || undefined,
                        color_name: (selectedColorVariant as any)?.name || (selectedColorVariant as any)?.color || selectedColor || undefined,
                        color_display_name: (selectedColorVariant as any)?.display_name || (selectedColorVariant as any)?.name || (selectedColorVariant as any)?.color || selectedColor || undefined,
                        variant_price: (selectedColorVariant as any)?.price,
                        variant_images: (selectedColorVariant as any)?.images || [],
                        color_stock_quantity: (selectedColorVariant as any)?.stock_quantity ?? null,
                        barcode: (selectedColorVariant as any)?.barcode || (selectedColorVariant as any)?.bar_code || null,
                        purchase_code: (selectedColorVariant as any)?.purchase_code || (selectedColorVariant as any)?.purchaseCode || null,
                    } : {}),
                    ...(selectedEyeHygieneVariant && {
                        eye_hygiene_variant_id: selectedEyeHygieneVariant.id,
                        eye_hygiene_variant_name: selectedEyeHygieneVariant.name,
                        eye_hygiene_variant_price: selectedEyeHygieneVariant.price,
                        eye_hygiene_variant_image_url: selectedEyeHygieneVariant.image_url
                    }),
                    ...(isEyeHygiene && !hasVariants && {
                        size_volume: eyeHygieneFormData.size_volume || undefined,
                        pack_type: eyeHygieneFormData.pack_type || undefined
                    }),
                    ...(selectedSizeVolumeVariant?.id != null && {
                        size_volume: selectedSizeVolumeVariant.size_volume,
                        pack_type: selectedSizeVolumeVariant.pack_type || undefined,
                        size_volume_variant_id: selectedSizeVolumeVariant.id,
                        variant_price: selectedSizeVolumeVariant.price,
                        variant_display_name: selectedSizeVolumeVariant.pack_type
                            ? `${selectedSizeVolumeVariant.size_volume} ${selectedSizeVolumeVariant.pack_type}`
                            : selectedSizeVolumeVariant.size_volume,
                    })
                },
                lens_type: selectedLensType === '' ? undefined : selectedLensType
            }

            if (!isAuthenticated) {
                savePendingCartAction({
                    type: 'standard',
                    request: cartRequest,
                    returnPath: '/cart',
                })
                navigate(`/login?redirect=${encodeURIComponent('/cart')}`)
                return
            }

            const result = await addItemToCart(cartRequest)
            if (result.success) {
                await syncCart()
                navigate('/cart')
            } else {
                alert(result.message || 'Failed to add product to cart. Please try again.')
            }
        } catch (error) {
            console.error('Error adding to cart:', error)
            alert('Failed to add product to cart. Please try again.')
        } finally {
            standardAddToCartLockRef.current = false
        }
    }

    const handleContactLensAddToCart = async () => {
        if (contactLensCheckoutLockRef.current) {
            return
        }

        if (!validateContactLensForm()) {
            return
        }

        const formType = contactLensFormConfig?.formType ||
            (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

        const effRightQty = rightEyeEnabled ? contactLensFormData.right_qty : 0
        const effLeftQty = leftEyeEnabled ? contactLensFormData.left_qty : 0
        const currentConfig = selectedConfig || selectedAstigmatismConfig
        const productAny = product as any
        const subCategoryId =
            contactLensFormConfig?.subCategory?.id ??
            productAny?.sub_category_id ??
            productAny?.subCategory?.id ??
            productAny?.sub_category?.id ??
            undefined

        const checkoutRequest: ContactLensCheckoutRequest = {
                product_id: product!.id,
                form_type: formType,
                ...(subCategoryId != null && !Number.isNaN(Number(subCategoryId))
                    ? { sub_category_id: Number(subCategoryId) }
                    : {}),
                ...(currentConfig?.id != null ? { config_id: Number(currentConfig.id) } : {}),
                right_qty: effRightQty,
                right_base_curve: rightEyeEnabled ? contactLensFormData.right_base_curve : '0',
                right_diameter: rightEyeEnabled ? contactLensFormData.right_diameter : '0',
                left_qty: effLeftQty,
                left_base_curve: leftEyeEnabled ? contactLensFormData.left_base_curve : '0',
                left_diameter: leftEyeEnabled ? contactLensFormData.left_diameter : '0',
                right_power: rightEyeEnabled ? contactLensFormData.right_power : '0.00',
                left_power: leftEyeEnabled ? contactLensFormData.left_power : '0.00',
                ...(formType === 'astigmatism' && {
                    ...(rightEyeEnabled && {
                        right_cylinder: contactLensFormData.right_cylinder,
                        right_axis: contactLensFormData.right_axis || undefined,
                    }),
                    ...(leftEyeEnabled && {
                        left_cylinder: contactLensFormData.left_cylinder,
                        left_axis: contactLensFormData.left_axis || undefined,
                    }),
                }),
                ...(selectedUnit != null ? { selected_unit: selectedUnit } : {}),
                ...(selectedColor && {
                    selected_color: selectedColor,
                    color_display_name: selectedProductColorLabel || undefined
                })
            }

        if (!isAuthenticated) {
            savePendingCartAction({
                type: 'contact_lens',
                request: checkoutRequest,
                returnPath: '/cart',
            })
            navigate(`/login?redirect=${encodeURIComponent('/cart')}`)
            return
        }

        contactLensCheckoutLockRef.current = true
        setContactLensLoading(true)
        try {
            if (isAuthenticated) {
                const result = await addContactLensToCart(checkoutRequest)

                // The API returns { success, message, data: { item } }
                // addContactLensToCart returns the full ContactLensCheckoutResponse
                if (result && result.success && result.data && result.data.item) {
                    if (import.meta.env.DEV) {
                        console.log('✅ Contact lens added to cart successfully:', result.data.item)
                    }

                    const apiItem = result.data.item
                    const expectedLineQty = effRightQty + effLeftQty
                    const reportedQty = Number(apiItem.quantity)
                    if (
                        apiItem.id &&
                        expectedLineQty > 0 &&
                        Number.isFinite(reportedQty) &&
                        reportedQty !== expectedLineQty
                    ) {
                        const fix = await updateCartItem(apiItem.id, expectedLineQty)
                        if (!fix.success && import.meta.env.DEV) {
                            console.warn('[Contact lens] Cart quantity mismatch; correction failed:', {
                                cartItemId: apiItem.id,
                                expectedLineQty,
                                reportedQty,
                                message: fix.message,
                            })
                        }
                    }

                    // Contact lens endpoint already created the cart line — only refresh from API.
                    await syncCart()
                    navigate('/cart')
                } else {
                    // Handle structured error response from improved service
                    const errorMessage = result?.message || 'Failed to add contact lens to cart. Please try again.'
                    
                    // Log detailed error for debugging (but only in development)
                    if (import.meta.env.DEV) {
                        console.error('❌ Failed to add contact lens to cart:', {
                            result,
                            hasSuccess: result?.success,
                            hasData: !!result?.data,
                            hasItem: !!result?.data?.item,
                            errorMessage
                        })
                    }
                    
                    // Provide user-friendly error messages
                    if (errorMessage.includes('Insufficient stock') || errorMessage.includes('Out of stock')) {
                        alert('This product is currently out of stock or the requested quantity exceeds available stock. Please try a smaller quantity or contact customer service.')
                    } else if (errorMessage.includes('Authentication') || errorMessage.includes('Unauthorized')) {
                        alert('You need to be logged in to add contact lenses to cart. Please log in and try again.')
                    } else if (errorMessage.includes('Network') || errorMessage.includes('connection')) {
                        alert('Network error occurred. Please check your internet connection and try again.')
                    } else {
                        alert(errorMessage)
                    }
                }
            } else {
                // For non-authenticated users, still add to local cart
                // (but they'll need to login at checkout)
                const cartProduct = {
                    id: product.id || 0,
                    name: product.name || '',
                    brand: getShopProductBrandLabel(product) || '',
                    category: product.category?.slug || 'contact-lenses',
                    price: calculateContactLensTotal,
                    image: getColorSpecificImageUrl(product, selectedImageIndex),
                    description: product.description || '',
                    inStock: product.in_stock || false,
                    unit: contactLensFormData.unit,
                    isContactLens: true,
                    customization: {
                        ...(selectedColor && {
                            selected_color: selectedColor,
                            color_display_name: selectedProductColorLabel || undefined
                        }),
                        contactLens: {
                            unit: contactLensFormData.unit,
                            right: {
                                qty: contactLensFormData.right_qty,
                                baseCurve: parseFloat(contactLensFormData.right_base_curve),
                                diameter: parseFloat(contactLensFormData.right_diameter),
                                // Power is required for BOTH Spherical and Astigmatism
                                power: parseFloat(contactLensFormData.right_power) || 0,
                                // Cylinder and Axis are ONLY for Astigmatism
                                ...(formType === 'astigmatism' && {
                                    cylinder: contactLensFormData.right_cylinder ? parseFloat(contactLensFormData.right_cylinder) : undefined,
                                    axis: contactLensFormData.right_axis ? parseInt(contactLensFormData.right_axis) : undefined
                                })
                            },
                            left: {
                                qty: contactLensFormData.left_qty,
                                baseCurve: parseFloat(contactLensFormData.left_base_curve),
                                diameter: parseFloat(contactLensFormData.left_diameter),
                                // Power is required for BOTH Spherical and Astigmatism
                                power: parseFloat(contactLensFormData.left_power) || 0,
                                // Cylinder and Axis are ONLY for Astigmatism
                                ...(formType === 'astigmatism' && {
                                    cylinder: contactLensFormData.left_cylinder ? parseFloat(contactLensFormData.left_cylinder) : undefined,
                                    axis: contactLensFormData.left_axis ? parseInt(contactLensFormData.left_axis) : undefined
                                })
                            }
                        }
                    }
                }
                addToCart(cartProduct)
                navigate('/cart')
            }
        } catch (error) {
            console.error('Error adding contact lens to cart:', error)
            alert('Failed to add to cart. Please try again.')
        } finally {
            contactLensCheckoutLockRef.current = false
            setContactLensLoading(false)
        }
    }

    return (
        <div className="bg-white min-h-screen product-detail-container">
            <Navbar />

            
            
            {/* Product Details */}
            <section className="pt-24 py-4 md:pt-24 md:py-6 px-3 sm:px-6" style={{ scrollMarginTop: '80px' }}>
                <div className="w-full min-w-0 mx-auto max-w-7xl">
                    {isContactLens ? (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8">
                            {/* Product Images - Left Side */}
                            <div>
                                {isContactLens ? (
                                    <div className="space-y-4">
                                        {/* Single Product Image */}
                                        <div className="relative bg-white rounded-lg overflow-hidden max-w-md mx-auto" style={{ aspectRatio: '1/1', maxHeight: '300px' }}>
                                            {(() => {
                                                const productImage = getVariantSpecificImageUrl(
                                                    product,
                                                    selectedImageIndex
                                                )

                                                return (
                                                    <>
                                                        <img
                                                            key={`product-${product.id}-unit-${selectedUnit ?? 'nounit'}-img-${selectedImageIndex}-${selectedColor || 'default'}-${unitImages[0] ?? 'main'}`}
                                                            src={productImage}
                                                            alt={product.name}
                                                            className="w-full h-full object-contain p-3 sm:p-4"
                                                            onError={(e) => {
                                                                const target = e.target as HTMLImageElement
                                                                if (import.meta.env.DEV) {
                                                                    console.warn('Product image failed to load for product:', product.id, product.name, 'Attempted URL:', target.src)
                                                                }
                                                                target.src = '/assets/images/frame1.png'
                                                            }}
                                                        />
                                                    </>
                                                )
                                            })()}
                                            {isProductOutOfStock && (
                                                <div className="absolute top-4 right-4 bg-red-600 text-white px-4 py-2 rounded-full text-sm font-semibold shadow-lg z-20 border-2 border-white">
                                                    <div className="flex items-center gap-2">
                                                        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                                                        </svg>
                                                        {t('shop.outOfStock')}
                                                    </div>
                                                </div>
                                            )}
                                            {salePriceNum && regularPriceNum && salePriceNum < regularPriceNum && (
                                                <div className="absolute top-4 left-4 bg-red-500 text-white px-4 py-2 rounded-full text-sm font-semibold">
                                                    Sale
                                                </div>
                                            )}
                                        </div>

                                        {/* Price Display */}
                                        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 rounded-xl p-6 border-2 border-blue-100 shadow-sm">
                                            <p className="text-sm font-semibold text-gray-600 uppercase tracking-wide mb-3">
                                                {calculateContactLensTotal > 0 ? 'Total Price' : 'Price'}
                                            </p>
                                            {(() => {
                                                const currentConfig = selectedConfig || selectedAstigmatismConfig
                                                const hasUnitPricing =
                                                    (Object.keys(contactLensPackResolution.allUnitPrices).length > 0) ||
                                                    (currentConfig &&
                                                        ((currentConfig as any).unit_prices || (currentConfig as any).unit_images))

                                                let displayUnitPrice: number | null = null
                                                const mergedDisplay =
                                                    selectedUnit != null
                                                        ? parseOptionalProductMoney(
                                                              contactLensPackResolution.allUnitPrices[String(selectedUnit)]
                                                          )
                                                        : null
                                                if (selectedUnit && mergedDisplay != null) {
                                                    displayUnitPrice = mergedDisplay
                                                } else if (selectedUnit && currentConfig && (currentConfig as any).unit_prices) {
                                                    const configUnitPrice = parseOptionalProductMoney(
                                                        (currentConfig as any).unit_prices[String(selectedUnit)]
                                                    )
                                                    if (configUnitPrice != null) {
                                                        displayUnitPrice = configUnitPrice
                                                    } else if (unitPrice !== null) {
                                                        displayUnitPrice = unitPrice
                                                    }
                                                } else if (unitPrice !== null) {
                                                    displayUnitPrice = unitPrice
                                                }

                                                return (
                                                    <>
                                                        {selectedUnit && hasUnitPricing && (
                                                            <p className="text-xs text-blue-600 font-medium mb-2">
                                                                Selected Pack Size: Unit {selectedUnit}
                                                                {displayUnitPrice !== null && (
                                                                    <span className="ml-2 text-gray-600">
                                                                        - €{displayUnitPrice.toFixed(2)} per pack
                                                                    </span>
                                                                )}
                                                            </p>
                                                        )}
                                                        <div className="flex items-baseline gap-3">
                                                            {calculateContactLensTotal > 0 ? (
                                                                <>
                                                                    <p className="text-3xl font-bold text-blue-950">
                                                                        €{calculateContactLensTotal.toFixed(2)}
                                                                    </p>
                                                                    {displayUnitPrice !== null && selectedUnit && (
                                                                        <p className="text-sm text-gray-500">
                                                                            (Pack Size: Unit {selectedUnit} - €{displayUnitPrice.toFixed(2)})
                                                                        </p>
                                                                    )}
                                                                </>
                                                            ) : (
                                                                <>
                                                                    {salePriceNum && regularPriceNum && salePriceNum < regularPriceNum ? (
                                                                        <>
                                                                            <p className="text-3xl font-bold text-blue-950">
                                                                                €{displayUnitPrice !== null ? displayUnitPrice.toFixed(2) : (salePriceNum || 0).toFixed(2)}
                                                                            </p>
                                                                            <p className="text-xl text-gray-400 line-through">
                                                                                €{(regularPriceNum || 0).toFixed(2)}
                                                                            </p>
                                                                        </>
                                                                    ) : (
                                                                        <p className="text-3xl font-bold text-blue-950">
                                                                            €{displayUnitPrice !== null ? displayUnitPrice.toFixed(2) : (regularPriceNum || 0).toFixed(2)}
                                                                        </p>
                                                                    )}
                                                                    {displayUnitPrice !== null && selectedUnit && (
                                                                        <p className="text-sm text-gray-500">
                                                                            (Pack Size: Unit {selectedUnit} - €{displayUnitPrice.toFixed(2)} per pack)
                                                                        </p>
                                                                    )}
                                                                </>
                                                            )}
                                                        </div>
                                                        {loadingUnitData && (
                                                            <div
                                                                className="mt-2 h-2 max-w-[12rem] animate-pulse rounded-full bg-slate-200/90"
                                                                aria-hidden
                                                            />
                                                        )}
                                                    </>
                                                )
                                            })()}
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        <div className="relative bg-white rounded-lg overflow-hidden mb-4" style={{ aspectRatio: '1/1' }}>
                                            {(() => {
                                                // Use color-specific image if color is selected
                                                const imageUrl = getColorSpecificImageUrl(product, selectedImageIndex)

                                                return (
                                                    <img
                                                        key={`product-${product.id}-img-${selectedImageIndex}-${selectedColor || 'default'}`}
                                                        src={imageUrl}
                                                        alt={product.name}
                                                        className="w-full h-full object-cover p-8"
                                                        onError={(e) => {
                                                            const target = e.target as HTMLImageElement
                                                            if (import.meta.env.DEV) {
                                                                console.warn('Image failed to load for product:', product.id, product.name, 'Attempted URL:', target.src)
                                                            }
                                                            target.src = '/assets/images/frame1.png'
                                                        }}
                                                    />
                                                )
                                            })()}
                                            {isProductOutOfStock && (
                                                <div className="absolute top-4 right-4 bg-red-600 text-white px-4 py-2 rounded-full text-sm font-semibold shadow-lg z-20 border-2 border-white">
                                                    <div className="flex items-center gap-2">
                                                        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                                                        </svg>
                                                        'Out of Stock'
                                                    </div>
                                                </div>
                                            )}
                                            {salePriceNum && regularPriceNum && salePriceNum < regularPriceNum && (
                                                <div className="absolute top-4 left-4 bg-red-500 text-white px-4 py-2 rounded-full text-sm font-semibold">
                                                    Sale
                                                </div>
                                            )}
                                        </div>

                                        {/* Color Selection - supports both 'colors' array (preferred) and 'color_images' array (fallback) */}
                                        {(() => {
                                            const p = product as any
                                            const colorsArray = (p.colors && Array.isArray(p.colors) && p.colors.length > 0)
                                                ? p.colors
                                                : (product.color_images && product.color_images.length > 0
                                                    ? product.color_images.map((ci: any) => ({
                                                        name: ci.name || ci.color,
                                                        display_name: ci.display_name || ci.name || ci.color,
                                                        value: ci.value || ci.hexCode || ci.color,
                                                        hexCode: ci.hexCode || '#E5E5E5',
                                                        price: ci.price,
                                                        stock_quantity: ci.stock_quantity,
                                                        stock_status: ci.stock_status,
                                                        images: ci.images || []
                                                    }))
                                                    : [])

                                            if (colorsArray.length === 0) return null

                                            return (
                                                <div className="mb-4">
                                                    <label className="block text-sm font-semibold text-blue-950 mb-2">
                                                        {t('shop.selectColor', 'Seleziona colore')}

                                                    </label>
                                                    <div className="flex gap-2 pb-2 overflow-x-auto no-scrollbar flex-nowrap scroll-smooth">
                                                        {colorsArray.map((color: any, index: number) => {
                                                            const colorValue = color.value || color.hexCode || color.color || color.name
                                                            const hexCode = color.hexCode || '#E5E5E5'
                                                            const rawDisplay = String(color.display_name || color.name || color.color || '').trim()
                                                            const displayName = contactLensColorDisplayLabel(
                                                                rawDisplay || null,
                                                                normalizeHexKey(String(color.hexCode || colorValue || ''))
                                                            )
                                                            const isSelected = selectedColor && (
                                                                (color.value && color.value.toLowerCase() === selectedColor.toLowerCase()) ||
                                                                (color.hexCode && color.hexCode.toLowerCase() === selectedColor.toLowerCase()) ||
                                                                (color.color && color.color.toLowerCase() === selectedColor.toLowerCase()) ||
                                                                (color.name && color.name.toLowerCase() === selectedColor.toLowerCase())
                                                            )

                                                            return (
                                                                <button
                                                                    key={index}
                                                                    onClick={() => {
                                                                        const already =
                                                                            selectedColor &&
                                                                            String(selectedColor).toLowerCase() === String(colorValue).toLowerCase()
                                                                        const next = already ? null : colorValue
                                                                        setSelectedColor(next)
                                                                        setSelectedImageIndex(0)
                                                                        setIsManuallySelectingImage(false)
                                                                        const url = new URL(window.location.href)
                                                                        if (next) url.searchParams.set('color', String(next))
                                                                        else url.searchParams.delete('color')
                                                                        window.history.pushState({}, '', url)
                                                                    }}
                                                                    className={`flex items-center gap-2 px-3.5 py-2 rounded-full border transition-all duration-200 flex-shrink-0 ${isSelected
                                                                        ? 'border-blue-950 bg-blue-50 text-blue-950 shadow-sm ring-1 ring-blue-950/20'
                                                                        : 'border-gray-200 bg-white hover:border-gray-300 text-gray-700'
                                                                        }`}
                                                                    title={displayName}
                                                                >
                                                                    {/* Color Swatch */}
                                                                    <span
                                                                        className="w-5 h-5 rounded-full border border-gray-200 shadow-inner"
                                                                        style={{ backgroundColor: hexCode }}
                                                                    />
                                                                    <span className="text-sm font-semibold capitalize whitespace-nowrap">
                                                                        {displayName}
                                                                    </span>

                                                                </button>
                                                            )
                                                        })}
                                                    </div>
                                                </div>
                                            )
                                        })()}

                                        {/* MM Caliber Selection - Dropdown */}
                                        {shouldShowCalibers && !shouldShowFrameMeasurements && (
                                            <div className="mb-4">
                                                <label className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-blue-950">
                                                    {t('shop.selectCaliber', 'Select Size (MM)')}
                                                    <button type="button" onClick={openMeasurementGuide} className={`relative inline-flex h-8 items-center gap-1 rounded-full px-2 text-sm font-bold shadow-sm transition ${hasOpenedMeasurementGuide ? 'bg-blue-100 text-blue-700 hover:bg-blue-200' : 'bg-blue-600 text-white hover:bg-blue-700 animate-pulse ring-4 ring-blue-200'}`} aria-label="Open measurement guide for Caliber, Ponte, and Asta" title="Measurement guide">
                                                        <span aria-hidden="true" className="text-base">ⓘ</span>
                                                        <span className="text-xs">Guida</span>
                                                    </button>
                                                </label>
                                                <div className="relative">
                                                    <select
                                                        value={selectedCaliber?.mm?.toString() || ''}
                                                        onChange={(e) => {
                                                            const mmValue = e.target.value;
                                                            if (mmValue) {
                                                                handleCaliberChange(mmValue);
                                                            }
                                                        }}
                                                        className="w-full px-4 py-3.5 pr-10 border-2 border-gray-300 rounded-xl bg-white text-base text-gray-900 font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 appearance-none cursor-pointer hover:border-gray-400 transition-colors"
                                                    >
                                                        <option value="" disabled>
                                                            Select frame size...
                                                        </option>
                                                        {productCalibers
                                                            .filter(c => c.is_active !== false && String(c.dimension || 'calibro').toLowerCase() === 'calibro')
                                                            .sort((a, b) => Number(a.mm) - Number(b.mm))
                                                            .map((caliber) => (
                                                                <option 
                                                                    key={caliber.mm} 
                                                                    value={caliber.mm.toString()}
                                                                >
                                                                    {caliber.mm}mm{caliber.price ? ` (+€${caliber.price})` : ''}
                                                                </option>
                                                            ))}
                                                    </select>
                                                    <div className="absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none">
                                                        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                                        </svg>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {/* Linked Ponte (Bridge) and Asta (Temple) Dropdowns for Selected Caliber */}
                                        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                                            <div>
                                                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-gray-500">
                                                    {t('shop.filters.bridge', 'Ponte')}
                                                </label>
                                                <select
                                                    value={selectedPonte}
                                                    onChange={(e) => setSelectedPonte(e.target.value)}
                                                    disabled={ponteOptions.length === 0}
                                                    className={`w-full appearance-none rounded-lg border py-2 pl-3 pr-8 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 ${ponteOptions.length > 0 ? 'border-gray-300 bg-white text-gray-900' : 'border-gray-200 bg-gray-50 text-gray-400'}`}
                                                >
                                                    <option value="">
                                                        {ponteOptions.length > 0
                                                            ? t('shop.selectBridge', 'Seleziona ponte')
                                                            : selectedCaliber
                                                            ? t('shop.noPonte', 'No ponte values')
                                                            : t('shop.selectCaliberFirst', 'Select caliber first')}
                                                    </option>
                                                    {ponteOptions.map((pv) => (
                                                        <option key={pv} value={pv}>
                                                            {pv} mm
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div>
                                                <label className="mb-1 flex items-center gap-1 text-xs font-medium text-gray-500">
                                                    {t('shop.filters.temples', 'Asta')}
                                                </label>
                                                <select
                                                    value={selectedAsta}
                                                    onChange={(e) => setSelectedAsta(e.target.value)}
                                                    disabled={astaOptions.length === 0}
                                                    className={`w-full appearance-none rounded-lg border py-2 pl-3 pr-8 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 ${astaOptions.length > 0 ? 'border-gray-300 bg-white text-gray-900' : 'border-gray-200 bg-gray-50 text-gray-400'}`}
                                                >
                                                    <option value="">
                                                        {astaOptions.length > 0
                                                            ? t('shop.selectTemple', 'Seleziona asta')
                                                            : selectedCaliber
                                                            ? t('shop.noAsta', 'No asta values')
                                                            : t('shop.selectCaliberFirst', 'Select caliber first')}
                                                    </option>
                                                    {astaOptions.map((av) => (
                                                        <option key={av} value={av}>
                                                            {av} mm
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        </div>

                                        {/* Eye Hygiene Variants Selection */}
                                        {productEyeHygieneVariants.length > 0 && (
                                            <div className="mb-4">
                                                <label className="block text-sm font-semibold text-blue-950 mb-2">
                                                    {t('shop.selectVariant', 'Select Variant')}
                                                </label>
                                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                                                    {productEyeHygieneVariants.map((variant: EyeHygieneVariant) => {
                                                        const isSelected = selectedEyeHygieneVariant?.id === variant.id

                                                        return (
                                                            <button
                                                                key={variant.id}
                                                                onClick={() => handleEyeHygieneVariantChange(variant.id)}
                                                                className={`relative p-4 rounded-xl border-2 transition-all duration-200 text-left ${
                                                                    isSelected
                                                                        ? 'border-blue-950 bg-blue-50 text-blue-950 shadow-sm ring-2 ring-blue-950/20'
                                                                        : 'border-gray-200 bg-white hover:border-gray-300 text-gray-700 hover:shadow-sm'
                                                                    }`}
                                                            >
                                                                {/* Variant Image */}
                                                                {variant.image_url && (
                                                                    <div className="w-full h-24 rounded-lg overflow-hidden bg-gray-50 border border-gray-200 mb-3">
                                                                        <img
                                                                            src={variant.image_url}
                                                                            alt={variant.name}
                                                                            className="w-full h-full object-cover"
                                                                            onError={(e) => {
                                                                                const target = e.target as HTMLImageElement
                                                                                target.style.display = 'none'
                                                                                const fallback = target.nextElementSibling as HTMLElement
                                                                                if (fallback) fallback.style.display = 'flex'
                                                                            }}
                                                                        />
                                                                        <div className="w-full h-full items-center justify-center text-gray-400" style={{ display: 'none' }}>
                                                                            <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                                                                            </svg>
                                                                        </div>
                                                                    </div>
                                                                )}
                                                                
                                                                {/* Variant Info */}
                                                                <div className="space-y-2">
                                                                    <h4 className="font-semibold text-sm leading-tight">{variant.name}</h4>
                                                                    {variant.description && (
                                                                        <p className="text-xs text-gray-600 line-clamp-2">{variant.description}</p>
                                                                    )}
                                                                    
                                                                    {/* Eye Hygiene Specific Details */}
                                                                    <div className="text-xs space-y-1">
                                                                        {variant.size_volume && (
                                                                            <div className="flex justify-between">
                                                                                <span className="text-gray-600">Size:</span>
                                                                                <span className="font-medium text-gray-900">{variant.size_volume}</span>
                                                                            </div>
                                                                        )}
                                                                        {variant.pack_type && (
                                                                            <div className="flex justify-between">
                                                                                <span className="text-gray-600">Pack:</span>
                                                                                <span className="font-medium text-gray-900">{variant.pack_type}</span>
                                                                            </div>
                                                                        )}
                                                                        {variant.expiry_date && (
                                                                            <div className="flex justify-between">
                                                                                <span className="text-gray-600">Expires:</span>
                                                                                <span className="font-medium text-gray-900">
                                                                                    {new Date(variant.expiry_date).toLocaleDateString()}
                                                                                </span>
                                                                            </div>
                                                                        )}
                                                                        <div className="flex justify-between">
                                                                            <span className="text-gray-600">Stock:</span>
                                                                            <span className={`font-medium ${
                                                                                variant.stock_quantity > 0 ? 'text-green-600' : 'text-red-600'
                                                                            }`}>
                                                                                {variant.stock_quantity} available
                                                                            </span>
                                                                        </div>
                                                                    </div>
                                                                    
                                                                    <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                                                                        <p className="font-bold text-base">€{variant.price.toFixed(2)}</p>
                                                                        {variant.compare_at_price && variant.compare_at_price > variant.price && (
                                                                            <span className="text-xs text-green-600 font-medium">
                                                                                Save €{(variant.compare_at_price - variant.price).toFixed(2)}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                </div>

                                                                {/* Selected Badge */}
                                                                {isSelected && (
                                                                    <div className="absolute top-2 right-2 w-6 h-6 bg-blue-950 text-white rounded-full flex items-center justify-center">
                                                                        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                                                            <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                                                        </svg>
                                                                    </div>
                                                                )}
                                                            </button>
                                                        )
                                                    })}
                                                </div>
                                            </div>
                                        )}

                                        {/* Thumbnail Images */}
                                        {(() => {
                                            let imagesArray: string[] = []

                                            const preferColorThumbs =
                                                isContactLens &&
                                                contactLensColorOptions.length > 0 &&
                                                !!selectedColor

                                            const packThumbImages = getPackImagesForSelectedUnit()
                                            if (isContactLens && selectedUnit != null && packThumbImages.length > 0) {
                                                imagesArray = packThumbImages
                                            } else if (isContactLens && !preferColorThumbs) {
                                                if (product.images) {
                                                    if (typeof product.images === 'string') {
                                                        try {
                                                            const parsed = JSON.parse(product.images)
                                                            imagesArray = Array.isArray(parsed)
                                                                ? parsed.filter(Boolean)
                                                                : [product.images]
                                                        } catch {
                                                            imagesArray = [product.images]
                                                        }
                                                    } else if (Array.isArray(product.images)) {
                                                        imagesArray = product.images.filter(Boolean)
                                                    }
                                                }
                                                if (imagesArray.length === 0) {
                                                    const one = getContactLensMainGalleryImageUrl(product, 0)
                                                    if (one) imagesArray = [one]
                                                }
                                            } else if (preferColorThumbs) {
                                                const p = product as any
                                                const mainUrls: string[] = []
                                                if (p.images) {
                                                    if (typeof p.images === 'string') {
                                                        try {
                                                            const parsed = JSON.parse(p.images)
                                                            if (Array.isArray(parsed)) mainUrls.push(...parsed.filter(Boolean))
                                                            else if (parsed) mainUrls.push(String(parsed))
                                                        } catch {
                                                            if (p.images.trim()) mainUrls.push(p.images)
                                                        }
                                                    } else if (Array.isArray(p.images)) {
                                                        mainUrls.push(...p.images.filter(Boolean))
                                                    }
                                                }
                                                let colorUrls: string[] = []
                                                if (p.colors && Array.isArray(p.colors)) {
                                                    const colorData = p.colors.find((c: any) =>
                                                        contactLensColorEntryMatches(selectedColor, c as Record<string, unknown>)
                                                    )
                                                    if (colorData?.images && Array.isArray(colorData.images) && colorData.images.length > 0) {
                                                        colorUrls = colorData.images.filter(Boolean)
                                                    } else if (typeof colorData?.image === 'string' && colorData.image.trim()) {
                                                        colorUrls = [colorData.image.trim()]
                                                    }
                                                }
                                                if (!colorUrls.length && product.color_images) {
                                                    const ci = product.color_images.find((x: any) =>
                                                        contactLensColorEntryMatches(selectedColor, x as Record<string, unknown>)
                                                    )
                                                    if (ci?.images && Array.isArray(ci.images) && ci.images.length > 0) {
                                                        colorUrls = ci.images.filter(Boolean)
                                                    } else if (typeof (ci as any)?.image === 'string' && String((ci as any).image).trim()) {
                                                        colorUrls = [String((ci as any).image).trim()]
                                                    }
                                                }
                                                const mergeUnique = (base: string[], extra: string[]) => {
                                                    const out = [...base.filter(Boolean)]
                                                    extra.filter(Boolean).forEach((u) => {
                                                        if (!out.includes(u)) out.push(u)
                                                    })
                                                    return out
                                                }
                                                imagesArray =
                                                    colorUrls.length > 0 ? mergeUnique(colorUrls, mainUrls) : [...mainUrls]
                                            } else if (unitImages.length > 0) {
                                                imagesArray = unitImages
                                            } else {
                                                // Second priority: Get images for selected color - supports both 'colors' array and 'color_images' array
                                                const p = product as any

                                                if (selectedColor) {
                                                    let colorOnly: string[] = []
                                                    // First try 'colors' array (preferred)
                                                    if (p.colors && Array.isArray(p.colors)) {
                                                        const colorData = p.colors.find((c: any) =>
                                                            contactLensColorEntryMatches(selectedColor, c as Record<string, unknown>)
                                                        )
                                                        if (colorData) {
                                                            if (Array.isArray(colorData.images) && colorData.images.length > 0) {
                                                                colorOnly = colorData.images.filter(Boolean)
                                                            } else if (typeof colorData.image === 'string' && colorData.image.trim()) {
                                                                colorOnly = [colorData.image.trim()]
                                                            }
                                                        }
                                                    }

                                                    // Fallback to 'color_images' array
                                                    if (colorOnly.length === 0 && product.color_images) {
                                                        const colorImage = product.color_images.find((ci: any) =>
                                                            contactLensColorEntryMatches(selectedColor, ci as Record<string, unknown>)
                                                        ) as any
                                                        if (colorImage) {
                                                            if (Array.isArray(colorImage.images) && colorImage.images.length > 0) {
                                                                colorOnly = colorImage.images.filter(Boolean)
                                                            } else if (typeof colorImage.image === 'string' && String(colorImage.image).trim()) {
                                                                colorOnly = [String(colorImage.image).trim()]
                                                            }
                                                        }
                                                    }

                                                    let mainUrls: string[] = []
                                                    if (product.images) {
                                                        if (typeof product.images === 'string') {
                                                            try {
                                                                const parsed = JSON.parse(product.images)
                                                                mainUrls = Array.isArray(parsed) ? parsed.filter(Boolean) : [product.images]
                                                            } catch {
                                                                mainUrls = [product.images]
                                                            }
                                                        } else if (Array.isArray(product.images)) {
                                                            mainUrls = product.images.filter(Boolean)
                                                        }
                                                    }
                                                    // Color selected → show all photos for that color in the sidebar
                                                    imagesArray = colorOnly.length > 0 ? [...colorOnly] : [...mainUrls]
                                                }

                                                // Fallback to regular images if no color images or no color selected
                                                if (imagesArray.length === 0 && product.images) {
                                                    if (typeof product.images === 'string') {
                                                        try {
                                                            imagesArray = JSON.parse(product.images)
                                                        } catch (e) {
                                                            imagesArray = [product.images]
                                                        }
                                                    } else if (Array.isArray(product.images)) {
                                                        imagesArray = product.images
                                                    }
                                                }
                                            }

                                            return imagesArray.length > 1 ? (
                                                <div className="flex flex-col gap-2">
                                                    {imagesArray.map((image, index) => (
                                                    <button
                                                        key={index}
                                                        onClick={() => {
                                                            setSelectedImageIndex(index)
                                                            setIsManuallySelectingImage(true) // User is manually selecting
                                                        }}
                                                        className={`flex-shrink-0 w-20 h-20 rounded-lg overflow-hidden border-2 ${selectedImageIndex === index
                                                                ? 'border-blue-950'
                                                                : 'border-gray-200'
                                                                }`}
                                                        >
                                                            <img
                                                                src={image}
                                                                alt={`${product.name} view ${index + 1}`}
                                                                className="w-full h-full object-cover"
                                                                onError={(e) => {
                                                                    const target = e.target as HTMLImageElement
                                                                    target.src = '/assets/images/frame1.png'
                                                                }}
                                                            />
                                                        </button>
                                                    ))}
                                                </div>
                                            ) : null
                                        })()}
                                    </>
                                )}
                            </div>

                            {/* Contact Lens Parameter Selection Form - Right Side */}
                            <div className="w-full">
                                <div className="bg-white border-2 border-gray-200 rounded-2xl p-4 sm:p-5 md:p-6 shadow-xl w-full">
                                    <div className="mb-6 pb-4 border-b-2 border-gray-100">
                                        <h2 className="text-2xl md:text-3xl font-bold text-gray-900 mb-2">
                                            {product?.name || 'Lenses'}
                                        </h2>
                                        <p className="text-base text-gray-600">
                                            Select your parameters for each eye
                                        </p>
                                    </div>

                                    {contactLensColorOptions.length > 0 ? (
                                        <div className="mb-6">
                                            <label
                                                htmlFor="contact-lens-color-select"
                                                className="block text-sm font-semibold text-gray-700 mb-2"
                                            >
                                                {t('shop.selectColor', 'Select Color')}
                                            </label>
                                            <select
                                                id="contact-lens-color-select"
                                                className="w-full max-w-md rounded-lg border-2 border-gray-200 bg-white px-3 py-2.5 text-sm font-medium text-gray-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                                                value={
                                                    contactLensColorOptions.some(
                                                        (o: { value: string; label: string }) =>
                                                            contactLensColorMatchKey(o.value) ===
                                                            contactLensColorMatchKey(selectedColor)
                                                    )
                                                        ? contactLensColorOptions.find(
                                                              (o: { value: string; label: string }) =>
                                                                  contactLensColorMatchKey(o.value) ===
                                                                  contactLensColorMatchKey(selectedColor)
                                                          )!.value
                                                        : ''
                                                }
                                                onChange={(e) => {
                                                    const v = e.target.value
                                                    if (!v) {
                                                        setSelectedColor(null)
                                                        setSelectedImageIndex(
                                                            getDefaultContactLensMainImageIndex(product, isContactLens)
                                                        )
                                                        setIsManuallySelectingImage(false)
                                                        const url = new URL(window.location.href)
                                                        url.searchParams.delete('color')
                                                        window.history.pushState({}, '', url)
                                                        return
                                                    }
                                                    setSelectedColor(v)
                                                    setSelectedImageIndex(0)
                                                    setIsManuallySelectingImage(false)
                                                    const url = new URL(window.location.href)
                                                    url.searchParams.set('color', v)
                                                    window.history.pushState({}, '', url)
                                                }}
                                            >
                                                <option value="">
                                                    {t('shop.selectColorPlaceholder', 'Select a colour')}
                                                </option>
                                                {contactLensColorOptions.map((opt: { value: string; label: string }, idx: number) => (
                                                    <option key={`${opt.value}-${idx}`} value={opt.value}>
                                                        {opt.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    ) : null}

                                    {/* Unit Selection (Pack Sizes) - Independent from Qty */}
                                    {contactLensPackResolution.availableUnits.length > 0 ? (
                                            <div className="mb-8">
                                                <label className="block text-sm font-semibold text-gray-700 mb-4">
                                                    Choose Pack Size
                                                </label>
                                                {contactLensErrors.selected_unit && (
                                                    <p className="mb-2 text-sm text-red-600">{contactLensErrors.selected_unit}</p>
                                                )}
                                                <div className="flex flex-wrap gap-2">
                                                    {contactLensPackResolution.availableUnits.map((unit: number) => {
                                                        const isSelected = selectedUnit === unit
                                                        const packPrice = contactLensPackResolution.allUnitPrices[String(unit)]
                                                        const hasPrice = packPrice !== undefined && Number.isFinite(packPrice)

                                                        return (
                                                            <button
                                                                key={unit}
                                                                type="button"
                                                                onClick={() => {
                                                                    if (isSelected) {
                                                                        setSelectedUnit(null)
                                                                        setUnitImages([])
                                                                    } else {
                                                                        const unitKey = String(unit)
                                                                        const packImgs =
                                                                            contactLensPackResolution.allUnitImages[unitKey] ||
                                                                            getUnitImagesFromConfig(
                                                                                selectedConfig || selectedAstigmatismConfig,
                                                                                unit
                                                                            )
                                                                        setUnitImages([])
                                                                        setSelectedUnit(unit)
                                                                        setContactLensErrors((prev) => {
                                                                            if (!prev.selected_unit) return prev
                                                                            const next = { ...prev }
                                                                            delete next.selected_unit
                                                                            return next
                                                                        })
                                                                        if (packImgs.length > 0) {
                                                                            setUnitImages(packImgs)
                                                                        }
                                                                        setSelectedImageIndex(0)
                                                                        setIsManuallySelectingImage(false)
                                                                    }
                                                                }}
                                                                className={`px-4 py-2 rounded-lg text-xs font-semibold transition-all duration-300 border shadow-sm hover:shadow-md ${isSelected
                                                                    ? 'bg-blue-600 text-white border-blue-600 shadow-md'
                                                                    : 'bg-white text-gray-700 border-gray-300 hover:border-blue-400 hover:bg-blue-50'
                                                                    }`}
                                                            >
                                                                <div className="flex flex-col items-center">
                                                                    <span className="font-medium text-xs">{unit} {unit === 1 ? 'Pack' : 'Packs'}</span>
                                                                    {hasPrice && (
                                                                        <span className="text-xs font-normal">
                                                                            €{packPrice.toFixed(2)}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </button>
                                                        )
                                                    })}
                                                </div>
                                            </div>
                                    ) : null}

                                    {/* Eyes Section - Horizontal Layout */}
                                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4 items-start">
                                        {/* Right Eye Section */}
                                        <div className={`bg-gradient-to-br from-blue-50 to-indigo-50 rounded-xl p-3 sm:p-4 border-2 shadow-sm transition-all h-full w-full ${rightEyeEnabled ? 'border-blue-100' : 'border-gray-200 opacity-50'
                                            }`}>
                                            <div className="flex items-center gap-2 mb-4">
                                                <label className="flex items-center gap-2 cursor-pointer">
                                                    <input
                                                        type="checkbox"
                                                        checked={rightEyeEnabled}
                                                        onChange={(e) => setRightEyeEnabled(e.target.checked)}
                                                        className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 cursor-pointer"
                                                    />
                                                    <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center shadow-md">
                                                        <span className="text-white font-bold text-sm">R</span>
                                                    </div>
                                                    <h3 className="text-lg md:text-xl font-bold text-gray-900">Right Eye (OD)</h3>
                                                </label>
                                            </div>

                                            <div className={`space-y-3 ${!rightEyeEnabled ? 'pointer-events-none' : ''}`}>
                                                {/* Qty Dropdown or Number Input - Full Width */}
                                                <div>
                                                    <label className="block text-xs font-semibold text-gray-600 mb-2">
                                                        Quantity (Qty)
                                                    </label>
                                                    {contactLensRightQtySelectOptions.length > 0 ? (
                                                        <div className="relative">
                                                            <select
                                                                value={String(
                                                                    (() => {
                                                                        const opts = contactLensRightQtySelectOptions
                                                                        const q = contactLensFormData.right_qty
                                                                        const hi = opts[opts.length - 1]
                                                                        return Math.min(Math.max(q < 1 ? 1 : q, 1), hi)
                                                                    })()
                                                                )}
                                                                onChange={(e) => {
                                                                    const selectedValue = parseInt(e.target.value, 10)
                                                                    if (!Number.isFinite(selectedValue)) return
                                                                    handleContactLensFieldChange('right_qty', selectedValue)
                                                                }}
                                                                disabled={!rightEyeEnabled}
                                                                className={`w-full px-3 py-2 border-2 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-sm appearance-none cursor-pointer ${contactLensErrors.right_qty ? 'border-red-500' : 'border-gray-300'
                                                                    } ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                            >
                                                                {contactLensRightQtySelectOptions.map((n) => (
                                                                    <option key={n} value={String(n)}>
                                                                        {n}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                            <div className="absolute right-2 bottom-2 pointer-events-none opacity-40">
                                                                <svg className="w-2.5 h-2.5 text-blue-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                </svg>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <input
                                                            type="number"
                                                            min={1}
                                                            max={
                                                                product?.stock_quantity != null &&
                                                                Number(product.stock_quantity) > 0
                                                                    ? Number(product.stock_quantity)
                                                                    : undefined
                                                            }
                                                            value={contactLensFormData.right_qty > 0 ? contactLensFormData.right_qty : ''}
                                                            onChange={(e) => {
                                                                const raw = e.target.value
                                                                if (raw === '') {
                                                                    handleContactLensFieldChange('right_qty', 0)
                                                                    return
                                                                }
                                                                const selectedValue = parseInt(raw, 10)
                                                                if (!Number.isFinite(selectedValue)) return
                                                                handleContactLensFieldChange('right_qty', selectedValue)
                                                            }}
                                                            disabled={!rightEyeEnabled}
                                                            className={`w-full px-3 py-2 border-2 rounded-lg bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-sm ${contactLensErrors.right_qty ? 'border-red-500' : 'border-gray-300'
                                                                } ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                        />
                                                    )}
                                                    {contactLensErrors.right_qty && (
                                                        <p className="mt-1 text-xs text-red-600 font-medium">{contactLensErrors.right_qty}</p>
                                                    )}
                                                </div>

                                                {/* Base Curve and Diameter - Grouped Together (Dropdown Selections) */}
                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                                                    <div className="space-y-1">
                                                        <label className="block text-xs font-semibold text-gray-600 mb-2">
                                                            Base Curve (B.C)
                                                        </label>
                                                        <div className="relative">
                                                            <select
                                                                value={contactLensFormData.right_base_curve || '00.00'}
                                                                onChange={(e) => handleContactLensFieldChange('right_base_curve', e.target.value)}
                                                                disabled={!rightEyeEnabled}
                                                                className={`w-full px-2 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-blue-700 appearance-none cursor-pointer text-base ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : 'border-gray-200'}`}
                                                            >
                                                                <option value="00.00" className="text-gray-900">--</option>
                                                                {rightBaseCurveOptions.map((v: string) => (
                                                                    <option key={v} value={v.toString()} className="text-gray-900">{v}</option>
                                                                ))}
                                                            </select>
                                                            <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                <svg className="w-2.5 h-2.5 text-blue-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                </svg>
                                                            </div>
                                                        </div>
                                                    </div>

                                                    <div className="space-y-1">
                                                        <label className="block text-xs font-semibold text-gray-600 mb-2">
                                                            Diameter (DIA)
                                                        </label>
                                                        <div className="relative">
                                                            <select
                                                                value={contactLensFormData.right_diameter || '00.00'}
                                                                onChange={(e) => handleContactLensFieldChange('right_diameter', e.target.value)}
                                                                disabled={!rightEyeEnabled}
                                                                className={`w-full px-2 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-blue-700 appearance-none cursor-pointer text-base ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : 'border-gray-200'}`}
                                                            >
                                                                <option value="00.00" className="text-gray-900">--</option>
                                                                {rightDiameterOptions.map((v: string) => (
                                                                    <option key={v} value={v.toString()} className="text-gray-900">{v}</option>
                                                                ))}
                                                            </select>
                                                            <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                <svg className="w-2.5 h-2.5 text-blue-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                </svg>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Right Eye Parameters (Power, Cylinder, Axis for Astigmatism) */}
                                            {(() => {
                                                const formType = contactLensFormConfig?.formType ||
                                                    (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

                                                if (formType === 'spherical') {
                                                    return (
                                                        <div className={`pt-3 border-t border-blue-200 ${!rightEyeEnabled ? 'pointer-events-none' : ''}`}>
                                                            <label className="block text-xs text-gray-500 mb-3">
                                                                * Power (PWR)
                                                            </label>
                                                            <div className="relative">
                                                                <select
                                                                    value={contactLensFormData.right_power || '00.00'}
                                                                    onChange={(e) => handleContactLensFieldChange('right_power', e.target.value)}
                                                                    disabled={!rightEyeEnabled}
                                                                    className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-blue-700 appearance-none cursor-pointer text-sm ${contactLensErrors.right_power ? 'border-red-500' : 'border-gray-200'
                                                                        } ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                >
                                                                    <option value="00.00">Select Power</option>
                                                                    {rightPowerOptions.map((v) => (
                                                                        <option key={v} value={v.toString()}>{v}</option>
                                                                    ))}
                                                                </select>
                                                                <div className="absolute right-2 bottom-2 pointer-events-none opacity-40">
                                                                    <svg className="w-2.5 h-2.5 text-blue-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                    </svg>
                                                                </div>
                                                            </div>
                                                            {contactLensErrors.right_power && (
                                                                <p className="mt-2 text-xs text-red-600 font-medium">{contactLensErrors.right_power}</p>
                                                            )}
                                                        </div>
                                                    )
                                                } else if (formType === 'astigmatism') {
                                                    return (
                                                        <div className={`mt-4 ${!rightEyeEnabled ? 'pointer-events-none' : ''}`}>
                                                            {/* Labels Row */}
                                                            <div className="grid grid-cols-3 gap-2 mb-1 text-center">
                                                                <label className="text-sm font-bold text-gray-500 uppercase tracking-wider">SPH</label>
                                                                <label className="text-sm font-bold text-gray-500 uppercase tracking-wider">CYL</label>
                                                                <label className="text-sm font-bold text-gray-500 uppercase tracking-wider">AXIS</label>
                                                            </div>

                                                            {/* Inputs Row */}
                                                            <div className="grid grid-cols-3 gap-1 sm:gap-2">
                                                                {/* SPH (Power) */}
                                                                <div className="relative">
                                                                    <select
                                                                        value={contactLensFormData.right_power || '00.00'}
                                                                        onChange={(e) => handleContactLensFieldChange('right_power', e.target.value)}
                                                                        disabled={!rightEyeEnabled}
                                                                        className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-blue-700 appearance-none cursor-pointer text-sm ${contactLensErrors.right_power ? 'border-red-500' : 'border-gray-200'
                                                                            } ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                    >
                                                                        <option value="00.00" className="text-gray-400">--</option>
                                                                        {rightPowerOptions.map((v) => (
                                                                            <option key={v} value={v.toString()}>{v}</option>
                                                                        ))}
                                                                    </select>
                                                                    <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                        <svg className="w-2.5 h-2.5 text-blue-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                        </svg>
                                                                    </div>
                                                                </div>

                                                                {/* CYL (Cylinder) */}
                                                                <div className="relative">
                                                                    <select
                                                                        value={contactLensFormData.right_cylinder || '00.00'}
                                                                        onChange={(e) => handleContactLensFieldChange('right_cylinder', e.target.value)}
                                                                        disabled={!rightEyeEnabled}
                                                                        className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-blue-700 appearance-none cursor-pointer text-sm ${contactLensErrors.right_cylinder ? 'border-red-500' : 'border-gray-200'
                                                                            } ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                    >
                                                                        <option value="00.00" className="text-gray-400">--</option>
                                                                        {cylinderOptions.map((v) => (
                                                                            <option key={v} value={v.toString()}>{v}</option>
                                                                        ))}
                                                                    </select>
                                                                    <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                        <svg className="w-2.5 h-2.5 text-blue-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                        </svg>
                                                                    </div>
                                                                </div>

                                                                {/* AXIS */}
                                                                <div className="relative">
                                                                    <select
                                                                        value={contactLensFormData.right_axis || '00.00'}
                                                                        onChange={(e) => handleContactLensFieldChange('right_axis', e.target.value)}
                                                                        disabled={!rightEyeEnabled}
                                                                        className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-blue-700 appearance-none cursor-pointer text-sm ${contactLensErrors.right_axis ? 'border-red-500' : 'border-gray-200'
                                                                            } ${!rightEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                    >
                                                                        <option value="00.00" className="text-gray-400">--</option>
                                                                        {axisOptions.map((v) => (
                                                                            <option key={v} value={v.toString()}>{v}</option>
                                                                        ))}
                                                                    </select>
                                                                    <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                        <svg className="w-2.5 h-2.5 text-blue-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                        </svg>
                                                                    </div>
                                                                </div>
                                                            </div>

                                                            {/* Error Messages */}
                                                            {(contactLensErrors.right_power || contactLensErrors.right_cylinder || contactLensErrors.right_axis) && (
                                                                <div className="mt-2 text-center text-xs text-red-600 font-medium">
                                                                    {contactLensErrors.right_power && <p>{contactLensErrors.right_power}</p>}
                                                                    {(contactLensErrors.right_cylinder || contactLensErrors.right_axis) && <p>Please select CYL and AXIS</p>}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )
                                                }

                                                return null
                                            })()}
                                        </div>

                                        {/* Left Eye Section */}
                                        <div className={`bg-gradient-to-br from-purple-50 to-pink-50 rounded-xl p-3 sm:p-4 border-2 shadow-sm transition-all h-full w-full ${leftEyeEnabled ? 'border-purple-100' : 'border-gray-200 opacity-50'
                                            }`}>
                                            <div className="flex items-center gap-2 mb-4">
                                                <label className="flex items-center gap-2 cursor-pointer">
                                                    <input
                                                        type="checkbox"
                                                        checked={leftEyeEnabled}
                                                        onChange={(e) => setLeftEyeEnabled(e.target.checked)}
                                                        className="w-4 h-4 text-purple-600 border-gray-300 rounded focus:ring-purple-500 cursor-pointer"
                                                    />
                                                    <div className="w-8 h-8 rounded-full bg-purple-600 flex items-center justify-center shadow-md">
                                                        <span className="text-white font-bold text-sm">L</span>
                                                    </div>
                                                    <h3 className="text-lg md:text-xl font-bold text-gray-900">Left Eye (OS)</h3>
                                                </label>
                                            </div>

                                            <div className={`space-y-3 ${!leftEyeEnabled ? 'pointer-events-none' : ''}`}>
                                                {/* Qty Dropdown or Number Input - Full Width */}
                                                <div>
                                                    <label className="block text-xs font-semibold text-gray-600 mb-2">
                                                        Quantity (Qty)
                                                    </label>
                                                    {contactLensLeftQtySelectOptions.length > 0 ? (
                                                        <div className="relative">
                                                            <select
                                                                value={String(
                                                                    (() => {
                                                                        const opts = contactLensLeftQtySelectOptions
                                                                        const q = contactLensFormData.left_qty
                                                                        const hi = opts[opts.length - 1]
                                                                        return Math.min(Math.max(q < 1 ? 1 : q, 1), hi)
                                                                    })()
                                                                )}
                                                                onChange={(e) => {
                                                                    const selectedValue = parseInt(e.target.value, 10)
                                                                    if (!Number.isFinite(selectedValue)) return
                                                                    handleContactLensFieldChange('left_qty', selectedValue)
                                                                }}
                                                                disabled={!leftEyeEnabled}
                                                                className={`w-full px-3 py-2 border-2 rounded-lg bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-sm appearance-none cursor-pointer ${contactLensErrors.left_qty ? 'border-red-500' : 'border-gray-300'
                                                                    } ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                            >
                                                                {contactLensLeftQtySelectOptions.map((n) => (
                                                                    <option key={n} value={String(n)}>
                                                                        {n}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                            <div className="absolute right-2 bottom-2 pointer-events-none opacity-40">
                                                                <svg className="w-2.5 h-2.5 text-purple-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                </svg>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <input
                                                            type="number"
                                                            min={1}
                                                            max={
                                                                product?.stock_quantity != null &&
                                                                Number(product.stock_quantity) > 0
                                                                    ? Number(product.stock_quantity)
                                                                    : undefined
                                                            }
                                                            value={contactLensFormData.left_qty > 0 ? contactLensFormData.left_qty : ''}
                                                            onChange={(e) => {
                                                                const raw = e.target.value
                                                                if (raw === '') {
                                                                    handleContactLensFieldChange('left_qty', 0)
                                                                    return
                                                                }
                                                                const selectedValue = parseInt(raw, 10)
                                                                if (!Number.isFinite(selectedValue)) return
                                                                handleContactLensFieldChange('left_qty', selectedValue)
                                                            }}
                                                            disabled={!leftEyeEnabled}
                                                            className={`w-full px-3 py-2 border-2 rounded-lg bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-sm ${contactLensErrors.left_qty ? 'border-red-500' : 'border-gray-300'
                                                                } ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                        />
                                                    )}
                                                    {contactLensErrors.left_qty && (
                                                        <p className="mt-1 text-xs text-red-600 font-medium">{contactLensErrors.left_qty}</p>
                                                    )}
                                                </div>

                                                {/* Base Curve and Diameter - Grouped Together (Dropdown Selections) */}
                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                                                    <div className="space-y-1">
                                                        <label className="block text-xs font-semibold text-gray-600 mb-2">
                                                            Base Curve (B.C)
                                                        </label>
                                                        <div className="relative">
                                                            <select
                                                                value={contactLensFormData.left_base_curve || '00.00'}
                                                                onChange={(e) => handleContactLensFieldChange('left_base_curve', e.target.value)}
                                                                disabled={!leftEyeEnabled}
                                                                className={`w-full px-2 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-purple-700 appearance-none cursor-pointer text-base ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : 'border-gray-200'}`}
                                                            >
                                                                <option value="00.00" className="text-gray-900">--</option>
                                                                {leftBaseCurveOptions.map((v: string) => (
                                                                    <option key={v} value={v.toString()} className="text-gray-900">{v}</option>
                                                                ))}
                                                            </select>
                                                            <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                <svg className="w-2.5 h-2.5 text-purple-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                </svg>
                                                            </div>
                                                        </div>
                                                    </div>

                                                    <div className="space-y-1">
                                                        <label className="block text-xs font-semibold text-gray-600 mb-2">
                                                            Diameter (DIA)
                                                        </label>
                                                        <div className="relative">
                                                            <select
                                                                value={contactLensFormData.left_diameter || '00.00'}
                                                                onChange={(e) => handleContactLensFieldChange('left_diameter', e.target.value)}
                                                                disabled={!leftEyeEnabled}
                                                                className={`w-full px-2 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-purple-700 appearance-none cursor-pointer text-base ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : 'border-gray-200'}`}
                                                            >
                                                                <option value="00.00" className="text-gray-900">--</option>
                                                                {leftDiameterOptions.map((v: string) => (
                                                                    <option key={v} value={v.toString()} className="text-gray-900">{v}</option>
                                                                ))}
                                                            </select>
                                                            <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                <svg className="w-2.5 h-2.5 text-purple-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                </svg>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Left Eye Parameters (Power, Cylinder, Axis for Astigmatism) */}
                                            {(() => {
                                                const formType = contactLensFormConfig?.formType ||
                                                    (isAstigmatismSubSubcategory ? 'astigmatism' : 'spherical')

                                                if (formType === 'spherical') {
                                                    return (
                                                        <div className={`pt-3 border-t border-purple-200 ${!leftEyeEnabled ? 'pointer-events-none' : ''}`}>
                                                            <label className="block text-xs text-gray-500 mb-3">
                                                                * Power (PWR)
                                                            </label>
                                                            <div className="relative">
                                                                <select
                                                                    value={contactLensFormData.left_power || '00.00'}
                                                                    onChange={(e) => handleContactLensFieldChange('left_power', e.target.value)}
                                                                    disabled={!leftEyeEnabled}
                                                                    className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-purple-700 appearance-none cursor-pointer text-sm ${contactLensErrors.left_power ? 'border-red-500' : 'border-gray-200'
                                                                        } ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                >
                                                                    <option value="00.00">Select Power</option>
                                                                    {leftPowerOptions.map((v) => (
                                                                        <option key={v} value={v.toString()}>{v}</option>
                                                                    ))}
                                                                </select>
                                                                <div className="absolute right-2 bottom-2 pointer-events-none opacity-40">
                                                                    <svg className="w-2.5 h-2.5 text-purple-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                    </svg>
                                                                </div>
                                                            </div>
                                                            {contactLensErrors.left_power && (
                                                                <p className="mt-2 text-xs text-red-600 font-medium">{contactLensErrors.left_power}</p>
                                                            )}
                                                        </div>
                                                    )
                                                } else if (formType === 'astigmatism') {
                                                    return (
                                                        <div className={`mt-4 ${!leftEyeEnabled ? 'pointer-events-none' : ''}`}>
                                                            {/* Labels Row */}
                                                            <div className="grid grid-cols-3 gap-2 mb-1 text-center">
                                                                <label className="text-sm font-bold text-gray-500 uppercase tracking-wider">SPH</label>
                                                                <label className="text-sm font-bold text-gray-500 uppercase tracking-wider">CYL</label>
                                                                <label className="text-sm font-bold text-gray-500 uppercase tracking-wider">AXIS</label>
                                                            </div>

                                                            {/* Inputs Row */}
                                                            <div className="grid grid-cols-3 gap-1 sm:gap-2">
                                                                {/* SPH (Power) */}
                                                                <div className="relative">
                                                                    <select
                                                                        value={contactLensFormData.left_power || '00.00'}
                                                                        onChange={(e) => handleContactLensFieldChange('left_power', e.target.value)}
                                                                        disabled={!leftEyeEnabled}
                                                                        className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-purple-700 appearance-none cursor-pointer text-sm ${contactLensErrors.left_power ? 'border-red-500' : 'border-gray-200'
                                                                            } ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                    >
                                                                        <option value="00.00" className="text-gray-400">--</option>
                                                                        {leftPowerOptions.map((v) => (
                                                                            <option key={v} value={v.toString()}>{v}</option>
                                                                        ))}
                                                                    </select>
                                                                    <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                        <svg className="w-2.5 h-2.5 text-purple-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                        </svg>
                                                                    </div>
                                                                </div>

                                                                {/* CYL (Cylinder) */}
                                                                <div className="relative">
                                                                    <select
                                                                        value={contactLensFormData.left_cylinder || '00.00'}
                                                                        onChange={(e) => handleContactLensFieldChange('left_cylinder', e.target.value)}
                                                                        disabled={!leftEyeEnabled}
                                                                        className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-purple-700 appearance-none cursor-pointer text-sm ${contactLensErrors.left_cylinder ? 'border-red-500' : 'border-gray-200'
                                                                            } ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                    >
                                                                        <option value="00.00" className="text-gray-400">--</option>
                                                                        {cylinderOptions.map((v) => (
                                                                            <option key={v} value={v.toString()}>{v}</option>
                                                                        ))}
                                                                    </select>
                                                                    <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                        <svg className="w-2.5 h-2.5 text-purple-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                        </svg>
                                                                    </div>
                                                                </div>

                                                                {/* AXIS */}
                                                                <div className="relative">
                                                                    <select
                                                                        value={contactLensFormData.left_axis || '00.00'}
                                                                        onChange={(e) => handleContactLensFieldChange('left_axis', e.target.value)}
                                                                        disabled={!leftEyeEnabled}
                                                                        className={`w-full px-1 py-3 border-2 rounded-xl bg-white focus:ring-2 focus:ring-purple-500 focus:border-purple-500 transition-all shadow-sm hover:shadow-md text-left font-bold text-purple-700 appearance-none cursor-pointer text-sm ${contactLensErrors.left_axis ? 'border-red-500' : 'border-gray-200'
                                                                            } ${!leftEyeEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                                    >
                                                                        <option value="00.00" className="text-gray-400">--</option>
                                                                        {axisOptions.map((v) => (
                                                                            <option key={v} value={v.toString()}>{v}</option>
                                                                        ))}
                                                                    </select>
                                                                    <div className="absolute right-1 bottom-1 pointer-events-none opacity-40">
                                                                        <svg className="w-2.5 h-2.5 text-purple-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 9l-7 7-7-7" />
                                                                        </svg>
                                                                    </div>
                                                                </div>
                                                            </div>

                                                            {/* Error Messages */}
                                                            {(contactLensErrors.left_power || contactLensErrors.left_cylinder || contactLensErrors.left_axis) && (
                                                                <div className="mt-2 text-center text-xs text-red-600 font-medium">
                                                                    {contactLensErrors.left_power && <p>{contactLensErrors.left_power}</p>}
                                                                    {(contactLensErrors.left_cylinder || contactLensErrors.left_axis) && <p>Please select CYL and AXIS</p>}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )
                                                }

                                                return null
                                            })()}
                                        </div>
                                    </div>

                                    {/* Copy Right to Left Button */}
                                    <div className="mt-6 mb-6 px-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setContactLensFormData(prev => ({
                                                    ...prev,
                                                    left_qty: prev.right_qty,
                                                    left_base_curve: prev.right_base_curve,
                                                    left_diameter: prev.right_diameter,
                                                    left_power: prev.right_power,
                                                    left_cylinder: prev.right_cylinder,
                                                    left_axis: prev.right_axis
                                                }))
                                                setLeftEyeEnabled(rightEyeEnabled)
                                            }}
                                            className="w-full px-4 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl font-semibold text-sm transition-all shadow-lg hover:shadow-xl flex items-center justify-center gap-2 border border-blue-500/20"
                                            title="Copy Right Eye settings to Left Eye"
                                        >
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                                            </svg>
                                            Copy Right to Left
                                        </button>
                                    </div>

                                    {/* Add to Cart Button */}
                                    <div className="mt-6 pt-4 border-t-2 border-gray-200">
                                        <button
                                            onClick={handleContactLensAddToCart}
                                            disabled={contactLensLoading || isProductOutOfStock}
                                            className={`w-full px-6 py-3 rounded-lg font-bold text-base transition-all duration-200 shadow-lg ${contactLensLoading || isProductOutOfStock
                                                ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                                                : 'bg-gradient-to-r from-green-600 via-green-600 to-emerald-600 text-white hover:from-green-700 hover:via-green-700 hover:to-emerald-700 hover:shadow-xl transform hover:-translate-y-1 active:translate-y-0'
                                                }`}
                                        >
                                            {contactLensLoading ? (
                                                <span className="flex items-center justify-center gap-2">
                                                    <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                                    </svg>
                                                    Adding to Cart...
                                                </span>
                                            ) : isProductOutOfStock ? (
                                                <span className="flex items-center justify-center gap-2">
                                                    {t('shop.outOfStock', 'Out of Stock')}
                                                </span>
                                            ) : (
                                                <span className="flex items-center justify-center gap-2">
                                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
                                                    </svg>
                                                    Add to Cart
                                                </span>
                                            )}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <>
                            <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-12">
                            {/* Product Images (Left Column) */}
                            <div>
                                {(() => {
                                    // Get all images for the selected color/fallback
                                    let imagesArray: string[] = []
                                    const p = product as any

                                    const packGalleryImages = getPackImagesForSelectedUnit()
                                    if (packGalleryImages.length > 0) {
                                        imagesArray = packGalleryImages
                                    } else {
                                        // For eye hygiene products with variants, use variant-specific images
                                        if (isEyeHygiene && selectedSizeVolumeVariant) {
                                            // Check if variant has multiple images (legacy support)
                                            const variantImages = (selectedSizeVolumeVariant as any).images
                                            if (variantImages && Array.isArray(variantImages) && variantImages.length > 0) {
                                                imagesArray = variantImages
                                            } else {
                                                // Use single variant image (image_url)
                                                const variantImageUrl = getVariantImageUrl(product, selectedSizeVolumeVariant as any, 0)
                                                imagesArray = [variantImageUrl]
                                            }
                                        } else if (selectedColor) {
                                            let colorOnly: string[] = []
                                            if (p.colors && Array.isArray(p.colors)) {
                                                const colorData = p.colors.find((c: any) =>
                                                    contactLensColorEntryMatches(selectedColor, c as Record<string, unknown>)
                                                )
                                                if (colorData) {
                                                    if (Array.isArray(colorData.images) && colorData.images.length > 0) {
                                                        colorOnly = colorData.images.filter(Boolean)
                                                    } else if (typeof colorData.image === 'string' && colorData.image.trim()) {
                                                        colorOnly = [colorData.image.trim()]
                                                    }
                                                }
                                            }

                                            if (colorOnly.length === 0 && product.color_images) {
                                                const colorImage = product.color_images.find((ci: any) =>
                                                    contactLensColorEntryMatches(selectedColor, ci as Record<string, unknown>)
                                                ) as any
                                                if (colorImage) {
                                                    if (Array.isArray(colorImage.images) && colorImage.images.length > 0) {
                                                        colorOnly = colorImage.images.filter(Boolean)
                                                    } else if (typeof colorImage.image === 'string' && String(colorImage.image).trim()) {
                                                        colorOnly = [String(colorImage.image).trim()]
                                                    }
                                                }
                                            }

                                            let mainUrls: string[] = []
                                            if (product.images) {
                                                if (typeof product.images === 'string') {
                                                    try {
                                                        const parsed = JSON.parse(product.images)
                                                        mainUrls = Array.isArray(parsed) ? parsed.filter(Boolean) : [product.images]
                                                    } catch {
                                                        mainUrls = [product.images]
                                                    }
                                                } else if (Array.isArray(product.images)) {
                                                    mainUrls = product.images.filter(Boolean)
                                                }
                                            }
                                            // Color selected → sidebar shows ALL photos for that color
                                            imagesArray = colorOnly.length > 0 ? [...colorOnly] : [...mainUrls]
                                        }

                                        // Fallback to regular images if no color images or no color selected
                                        if (imagesArray.length === 0 && product.images) {
                                            if (typeof product.images === 'string') {
                                                try {
                                                    imagesArray = JSON.parse(product.images)
                                                } catch (e) {
                                                    imagesArray = [product.images]
                                                }
                                            } else if (Array.isArray(product.images)) {
                                                imagesArray = product.images
                                            }
                                        }

                                        // Ensure at least one image
                                        if (imagesArray.length === 0) {
                                            imagesArray = [getProductImageUrl(product, 0)]
                                        }
                                    }

                                    // Ensure selectedImageIndex is within bounds
                                    const safeSelectedIndex = imagesArray.length > 0 ? Math.min(selectedImageIndex, imagesArray.length - 1) : 0

                                    // Main viewer follows the sidebar gallery (all color images when a color is selected)
                                    const selectedImage =
                                        !isManuallySelectingImage && selectedEyeHygieneVariant
                                            ? getVariantSpecificImageUrl(product, selectedImageIndex)
                                            : imagesArray[safeSelectedIndex]

                                    return (
                                        <div className="grid min-w-0 grid-cols-[4rem_minmax(0,1fr)] gap-3 mb-6 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-4">
                                            {/* Left: Small thumbnails stacked vertically */}
                                            <div className="flex min-w-0 flex-col gap-2 sm:gap-3">
                                                {imagesArray.map((image, index) => (
                                                    <button
                                                        key={`${index}-${selectedSizeVolumeVariant?.id || 'no-variant'}-${selectedEyeHygieneVariant?.id || 'no-eye-variant'}`}
                                                        onClick={() => {
                                                            setSelectedImageIndex(index)
                                                            setIsManuallySelectingImage(true) // User is manually selecting
                                                        }}
                                                        className={`relative h-16 w-16 shrink-0 rounded-xl overflow-hidden border-2 transition-all duration-200 flex items-center justify-center sm:h-24 sm:w-24 ${index === safeSelectedIndex
                                                            ? 'border-blue-950 ring-2 ring-blue-100 scale-105 shadow-md'
                                                            : 'border-gray-200 hover:border-blue-200'
                                                            }`}
                                                    >
                                                        <img
                                                            src={image}
                                                            alt={`${product.name} view ${index + 1}`}
                                                            className="w-full h-full object-contain p-2"
                                                            onError={(e) => {
                                                                const target = e.target as HTMLImageElement
                                                                target.src = '/assets/images/frame1.png'
                                                            }}
                                                        />
                                                    </button>
                                                ))}
                                            </div>

                                            {/* Right: Large main image display area */}
                                            <div className="min-w-0">
                                                <div className="relative aspect-square bg-white rounded-2xl overflow-hidden shadow-inner border border-slate-200/80 flex items-center justify-center">
                                                    <img
                                                        key={`product-${product.id}-img-${safeSelectedIndex}-${selectedColor || 'default'}-${selectedSizeVolumeVariant?.id || 'no-variant'}-${selectedEyeHygieneVariant?.id || 'no-eye-variant'}`}
                                                        src={selectedImage}
                                                        alt={product.name}
                                                        className="w-full h-full object-contain p-4 sm:p-6 transform transition-transform duration-500 hover:scale-105"
                                                        onError={(e) => {
                                                            const target = e.target as HTMLImageElement
                                                            const attemptedUrl = target.src
                                                            
                                                            if (import.meta.env.DEV) {
                                                                console.warn('[ProductDetail] Main image failed to load:', {
                                                                    product: product.name,
                                                                    attemptedUrl,
                                                                    selectedVariant: selectedSizeVolumeVariant?.id
                                                                })
                                                            }

                                                            target.src = '/assets/images/frame1.png'
                                                        }}
                                                    />
                                                    {hasValidSale && (
                                                        <div className="absolute top-6 left-6 bg-red-600 text-white px-4 py-1.5 rounded-full font-bold text-sm shadow-lg transform -rotate-2">
                                                            Sale
                                                        </div>
                                                    )}
                                                </div>

                                                {/* Color Selection below the large image */}
                                                {(() => {
                                                    const colorsArray = (p.colors && Array.isArray(p.colors) && p.colors.length > 0)
                                                        ? p.colors
                                                        : (product.color_images && product.color_images.length > 0
                                                            ? product.color_images.map((ci: any) => ({
                                                                name: ci.name || ci.color,
                                                                display_name: ci.display_name || ci.name || ci.color,
                                                                value: ci.value || ci.hexCode || ci.color,
                                                                hexCode: ci.hexCode || '#E5E5E5',
                                                                price: ci.price,
                                                                stock_quantity: ci.stock_quantity,
                                                                stock_status: ci.stock_status,
                                                                images: ci.images || []
                                                            }))
                                                            : [])

                                                    if (colorsArray.length === 0) return null

                                                    return (
                                                        <div className="mt-6">
                                                            <label className="block text-sm font-semibold text-blue-950 mb-3">
                                                                {t('shop.selectColor', 'Seleziona colore')}

                                                            </label>
                                                            <div className="flex gap-2 pb-2 overflow-x-auto no-scrollbar flex-nowrap scroll-smooth">
                                                                {colorsArray.map((color: any, index: number) => {
                                                                    const colorValue = color.value || color.hexCode || color.color || color.name
                                                                    const hexCode = color.hexCode || '#E5E5E5'
                                                                    const displayName = color.display_name || color.name || color.color || 'Color'
                                                                    const variantPrice = color.price !== undefined && color.price !== null
                                                                        ? Number(color.price)
                                                                        : null
                                                                    const isSelected = selectedColor && (
                                                                        (color.value && color.value.toLowerCase() === selectedColor.toLowerCase()) ||
                                                                        (color.hexCode && color.hexCode.toLowerCase() === selectedColor.toLowerCase()) ||
                                                                        (color.color && color.color.toLowerCase() === selectedColor.toLowerCase()) ||
                                                                        (color.name && color.name.toLowerCase() === selectedColor.toLowerCase())
                                                                    )

                                                                    return (
                                                                        <button
                                                                            key={index}
                                                                            type="button"
                                                                            onClick={(e) => {
                                                                                e.preventDefault()
                                                                                e.stopPropagation()
                                                                                const already =
                                                                                    selectedColor &&
                                                                                    String(selectedColor).toLowerCase() === String(colorValue).toLowerCase()
                                                                                const next = already ? null : colorValue
                                                                                setSelectedColor(next)
                                                                                setSelectedImageIndex(0)
                                                                                setIsManuallySelectingImage(false)
                                                                                const url = new URL(window.location.href)
                                                                                if (next) url.searchParams.set('color', String(next))
                                                                                else url.searchParams.delete('color')
                                                                                window.history.pushState({}, '', url)
                                                                            }}
                                                                            className={`flex items-center gap-2 px-3 py-1.5 rounded-full border transition-all duration-200 shadow-sm flex-shrink-0 ${isSelected
                                                                                ? 'border-blue-950 bg-blue-50 text-blue-950 ring-1 ring-blue-950/20'
                                                                                : 'border-gray-200 bg-white hover:border-blue-200 text-gray-700'
                                                                                }`}
                                                                            title={displayName}
                                                                        >
                                                                            {/* Color Swatch */}
                                                                            <span
                                                                                className="w-4 h-4 rounded-full border border-gray-200 flex-shrink-0 shadow-inner"
                                                                                style={{ backgroundColor: hexCode }}
                                                                            />
                                                                            <div className="flex flex-col items-start leading-none">
                                                                                <span className="text-xs font-semibold capitalize whitespace-nowrap">
                                                                                    {displayName}
                                                                                </span>
                                                                                {variantPrice !== null && variantPrice !== Number(product.price || 0) && (
                                                                                    <span className="text-[10px] opacity-70 mt-0.5">
                                                                                        €{variantPrice.toFixed(2)}
                                                                                    </span>
                                                                                )}
                                                                            </div>
                                                                        </button>
                                                                    )
                                                                })}
                                                            </div>
                                                        </div>
                                                    )
                                                })()}
                                            </div>
                                        </div>
                                    )
                                })()}
                            </div>

                            {/* Product Info (Right Column) */}
                            <div className="min-w-0">
                                <div className="mb-6">
                                    {productBrandEyebrow ? (
                                        <p className="text-sm font-bold text-blue-600 uppercase tracking-widest mb-2 px-1">
                                            {productBrandEyebrow}
                                        </p>
                                    ) : null}
                                    <h1 className="text-2xl md:text-3xl font-bold text-gray-900 mb-2 leading-tight">
                                        {product.name}
                                    </h1>

                                    {/* Calibro / Ponte / Asta — under model name (frame products) */}
                                    {shouldShowFrameMeasurements && (
                                        <div className="mb-4 rounded-xl border border-blue-100 bg-blue-50/50 p-3">
                                            <div className="mb-2 flex items-center justify-between gap-3">
                                                <p className="text-sm font-semibold text-blue-950">{sizeGuide.title}</p>
                                                <button type="button" onClick={openMeasurementGuide} className={`relative inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-sm font-bold shadow-sm transition ${hasOpenedMeasurementGuide ? 'bg-blue-100 text-blue-700 hover:bg-blue-200' : 'bg-blue-600 text-white hover:bg-blue-700 animate-pulse ring-4 ring-blue-200'}`} aria-label="Open measurement guide for Caliber, Ponte, and Asta" title="Measurement guide">
                                                    <span aria-hidden="true" className="text-lg">ⓘ</span>
                                                    <span>Guida alle misure</span>
                                                </button>
                                            </div>
                                            <div className="grid grid-cols-3 gap-2 sm:gap-3">
                                            {frameMeasurementOptions.calibro.length > 0 && (
                                                <div className="min-w-0">
                                                    <label className="mb-1.5 flex items-center gap-1 text-[10px] font-medium text-gray-500 sm:text-xs">
                                                        {t('shop.filters.caliber', 'Calibro')}
                                                    </label>
                                                    <select
                                                        value={selectedCalibro}
                                                        onChange={(e) => {
                                                            const v = e.target.value
                                                            setSelectedCalibro(v)
                                                            // Linked: selecting calibro updates ponte and asta from the same entry
                                                            if (v) handleCaliberChange(v)
                                                            else {
                                                                setSelectedCaliber(null)
                                                                setSelectedPonte('')
                                                                setSelectedAsta('')
                                                            }
                                                        }}
                                                        className="w-full cursor-pointer appearance-none rounded-lg border border-gray-300 bg-white py-2 pl-2 pr-5 text-xs text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 sm:pl-3 sm:pr-8 sm:text-sm"
                                                    >
                                                        <option value="">
                                                            {t('shop.selectCaliber', 'Seleziona calibro')}
                                                        </option>
                                                        {frameMeasurementOptions.calibro.map((mm) => (
                                                            <option key={mm} value={mm}>
                                                                {mm} mm
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>
                                            )}
                                            <div className="min-w-0">
                                                <label className="mb-1.5 flex items-center gap-1 text-[10px] font-medium text-gray-500 sm:text-xs">
                                                    {t('shop.filters.bridge', 'Ponte')}
                                                </label>
                                                <select
                                                    value={selectedPonte}
                                                    onChange={(e) => setSelectedPonte(e.target.value)}
                                                    disabled={ponteOptions.length === 0}
                                                    className={`w-full appearance-none rounded-lg border py-2 pl-2 pr-5 text-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 sm:pl-3 sm:pr-8 sm:text-sm ${ponteOptions.length > 0 ? 'border-gray-300 bg-white text-gray-900' : 'border-gray-200 bg-gray-50 text-gray-400'}`}
                                                >
                                                    <option value="">
                                                        {ponteOptions.length > 0
                                                            ? t('shop.selectBridge', 'Seleziona ponte')
                                                            : selectedCalibro
                                                            ? t('shop.noPonte', 'No ponte values')
                                                            : t('shop.selectCaliberFirst', 'Select caliber first')}
                                                    </option>
                                                    {ponteOptions.map((pv) => (
                                                        <option key={pv} value={pv}>
                                                            {pv} mm
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            <div className="min-w-0">
                                                <label className="mb-1.5 flex items-center gap-1 text-[10px] font-medium text-gray-500 sm:text-xs">
                                                    {t('shop.filters.temples', 'Asta')}
                                                </label>
                                                <select
                                                    value={selectedAsta}
                                                    onChange={(e) => setSelectedAsta(e.target.value)}
                                                    disabled={astaOptions.length === 0}
                                                    className={`w-full appearance-none rounded-lg border py-2 pl-2 pr-5 text-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 sm:pl-3 sm:pr-8 sm:text-sm ${astaOptions.length > 0 ? 'border-gray-300 bg-white text-gray-900' : 'border-gray-200 bg-gray-50 text-gray-400'}`}
                                                >
                                                    <option value="">
                                                        {astaOptions.length > 0
                                                            ? t('shop.selectTemple', 'Seleziona asta')
                                                            : selectedCalibro
                                                            ? t('shop.noAsta', 'No asta values')
                                                            : t('shop.selectCaliberFirst', 'Select caliber first')}
                                                    </option>
                                                    {astaOptions.map((av) => (
                                                        <option key={av} value={av}>
                                                            {av} mm
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            </div>
                                        </div>
                                    )}

                                    {/* Free Gift Badge */}
                                    {productGifts.length > 0 && (
                                        <div className="mt-2 flex flex-wrap gap-2">
                                            {productGifts.map(gift => (
                                                <div key={gift.id} className="inline-flex items-center gap-1.5 bg-green-50 text-green-700 px-3 py-1 rounded-full border border-green-100 shadow-sm">
                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V6a2 2 0 10-2 2h2zm0 0H5.5A2.5 2.5 0 003 10.5v2a2.5 2.5 0 002.5 2.5h13a2.5 2.5 0 002.5-2.5v-2a2.5 2.5 0 00-2.5-2.5H12z" />
                                                    </svg>
                                                    <span className="text-xs font-bold uppercase tracking-wider">
                                                        Free Gift: {gift.gift_product?.name || 'Bonus Item'}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                    {/* Price */}
                                    <div className="mb-8 p-6 bg-gray-50 rounded-2xl border border-gray-100 shadow-sm">
                                        <div className="flex flex-wrap items-center gap-4">
                                            {originalPrice ? (
                                                <div className="flex items-center gap-6">
                                                    <span className="text-5xl font-extrabold text-blue-950">
                                                        €{(displayPrice || 0).toFixed(2)}
                                                    </span>
                                                    <div className="flex flex-col gap-1">
                                                        <span className="text-xl text-gray-400 line-through font-medium">
                                                            €{(originalPrice || 0).toFixed(2)}
                                                        </span>
                                                        {pdpFlashBadgeLabel &&
                                                        pdpFlashActive &&
                                                        normalizeFlashDiscountType(pdpFlashOffer?.discount_type) !==
                                                            'free_shipping' ? (
                                                            <span className="text-sm font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded ml-[-4px] w-fit">
                                                                {pdpFlashBadgeLabel}
                                                            </span>
                                                        ) : (
                                                            <span className="text-sm font-bold text-red-600 bg-red-50 px-2 py-0.5 rounded ml-[-4px] w-fit">
                                                                SAVE{' '}
                                                                {Math.round(
                                                                    ((originalPrice - (displayPrice || 0)) / originalPrice) * 100
                                                                )}
                                                                %
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            ) : (
                                                <span className="text-5xl font-extrabold text-blue-950">
                                                    €{(displayPrice || 0).toFixed(2)}
                                                </span>
                                            )}
                                            {pdpFlashBadgeLabel &&
                                                pdpFlashActive &&
                                                (normalizeFlashDiscountType(pdpFlashOffer?.discount_type) ===
                                                    'free_shipping' ||
                                                    !originalPrice) && (
                                                    <span className="shrink-0 rounded-md bg-red-600 px-2.5 py-1 text-sm font-bold text-white">
                                                        {pdpFlashBadgeLabel}
                                                    </span>
                                                )}
                                        </div>
                                    </div>

                                    {/* Eye Hygiene Fields Section - Variant Selector (New) or Legacy Form */}
                                    {isEyeHygiene && !isAccessory && (() => {
                                        const p = product as any
                                        // Check for variants - prioritize fetched variants, then check product object
                                        const variantsArray = fetchedVariants.length > 0
                                            ? fetchedVariants
                                            : (p.sizeVolumeVariants || p.size_volume_variants || [])
                                        const hasVariants = variantsArray && Array.isArray(variantsArray) && variantsArray.length > 0

                                        // Show loading state while fetching variants
                                        if (variantsLoading) {
                                            return (
                                                <div className="mb-8 animate-pulse rounded-2xl border border-blue-100 bg-blue-50/80 p-6 shadow-sm">
                                                    <div className="mb-4 h-7 w-40 rounded bg-slate-200/90" />
                                                    <div className="space-y-3">
                                                        <div className="h-10 rounded-lg bg-white/80" />
                                                        <div className="h-10 rounded-lg bg-white/80" />
                                                    </div>
                                                </div>
                                            )
                                        }

                                        // If product has variants from API, use variant selector
                                        if (hasVariants) {
                                            // Extract unique size_volume and pack_type options from variants
                                            const activeVariants = variantsArray.filter((v: SizeVolumeVariant | any) =>
                                                (v.is_active !== false && v.is_active !== undefined) || v.is_active === true
                                            )

                                            const sizeVolumeOptions = Array.from(new Set(
                                                activeVariants
                                                    .map((v: SizeVolumeVariant | any) => v.size_volume)
                                                    .filter(Boolean)
                                            )).sort()

                                            const selectedSizeVolume = selectedSizeVolumeVariant?.size_volume || ''

                                            const normalizeVolume = (v: string) =>
                                                String(v).trim().toLowerCase().replace(/\s+/g, '')

                                            // Find matching variant (case-insensitive: "90 Ml" vs "90ml")
                                            const findMatchingVariant = (sizeVol: string, packType: string | null) => {
                                                if (!sizeVol) return null
                                                const normVol = normalizeVolume(sizeVol)

                                                if (packType) {
                                                    return activeVariants.find((v: SizeVolumeVariant | any) =>
                                                        normalizeVolume(v.size_volume) === normVol &&
                                                        v.pack_type === packType
                                                    ) || null
                                                }

                                                const variantWithoutPackType = activeVariants.find((v: SizeVolumeVariant | any) =>
                                                    normalizeVolume(v.size_volume) === normVol && !v.pack_type
                                                )

                                                return variantWithoutPackType || activeVariants.find((v: SizeVolumeVariant | any) =>
                                                    normalizeVolume(v.size_volume) === normVol
                                                ) || null
                                            }

                                            // Handler for size/volume change
                                            const handleSizeVolumeChange = (sizeVol: string) => {
                                                if (!sizeVol) {
                                                    setSelectedSizeVolumeVariant(null)
                                                    variantQuantityRef.current = 1
                                                    setVariantQuantity(1)
                                                    setSelectedImageIndex(0) // Reset image index
                                                    return
                                                }

                                                // Find first available variant for the selected size/volume (ignore pack type)
                                                const matchingVariant = findMatchingVariant(sizeVol, null)

                                                if (matchingVariant) {
                                                    const variant = matchingVariant as SizeVolumeVariant
                                                    setSelectedSizeVolumeVariant({
                                                        id: variant.id,
                                                        size_volume: variant.size_volume,
                                                        pack_type: variant.pack_type || null,
                                                        price: Number(variant.price || 0),
                                                        compare_at_price: variant.compare_at_price ? Number(variant.compare_at_price) : null,
                                                        stock_quantity: Number(variant.stock_quantity || 0),
                                                        stock_status: (variant.stock_status || 'in_stock') as 'in_stock' | 'out_of_stock' | 'backorder',
                                                        expiry_date: variant.expiry_date || null,
                                                        image_url: variant.image_url || null, // Include image_url field
                                                        is_active: variant.is_active !== false,
                                                        sort_order: variant.sort_order || 0
                                                    })
                                                    // Reset quantity to 1 when variant changes
                                                    variantQuantityRef.current = 1
                                                    setVariantQuantity(1)
                                                    setSelectedImageIndex(0) // Reset image index to show variant's first image
                                                } else {
                                                    setSelectedSizeVolumeVariant(null)
                                                    variantQuantityRef.current = 1
                                                    setVariantQuantity(1)
                                                    setSelectedImageIndex(0) // Reset image index
                                                }
                                            }

                                            return (
                                                <div className="mb-8 bg-blue-50 p-6 rounded-2xl border border-blue-100 shadow-sm">
                                                    <h2 className="text-lg font-bold text-gray-900 mb-4 border-b border-blue-200 pb-2">
                                                        Select Options
                                                    </h2>

                                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                                                        {/* Size/Volume Dropdown */}
                                                        {sizeVolumeOptions.length > 0 && (
                                                            <div className="flex flex-col">
                                                                <label className="text-xs font-bold text-gray-700 uppercase mb-2">
                                                                    Capacity in ML <span className="text-red-500">*</span>
                                                                </label>
                                                                <select
                                                                    value={selectedSizeVolume}
                                                                    onChange={(e) => handleSizeVolumeChange(e.target.value)}
                                                                    className="w-full px-4 py-3 rounded-lg border-2 border-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-200 outline-none transition-all bg-white text-gray-900 font-medium"
                                                                    required
                                                                >
                                                                    <option value="">Select Capacity</option>
                                                                    {sizeVolumeOptions.map((option) => (
                                                                        <option key={option} value={option}>
                                                                            {option}
                                                                        </option>
                                                                    ))}
                                                                </select>
                                                            </div>
                                                        )}

                                                        {/* Caliber (MM) Selector for Frames/Glasses */}
                                                        {productCalibers.length > 0 && (
                                                            <div className="flex flex-col">
                                                                <label className="mb-2 flex items-center gap-1 text-xs font-bold uppercase text-gray-700">
                                                                    Frame Size (mm) <span className="text-red-500">*</span>
                                                                </label>
                                                                <select
                                                                    value={selectedCaliber?.mm || ''}
                                                                    onChange={(e) => handleCaliberChange(e.target.value)}
                                                                    className="w-full px-4 py-3 rounded-lg border-2 border-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-200 outline-none transition-all bg-white text-gray-900 font-medium"
                                                                    required
                                                                >
                                                                    <option value="">Select Frame Size</option>
                                                                    {productCalibers
                                                                        .filter(c => c.is_active !== false && String(c.dimension || 'calibro').toLowerCase() === 'calibro')
                                                                        .sort((a, b) => Number(a.mm) - Number(b.mm))
                                                                        .map((caliber) => (
                                                                            <option key={caliber.mm} value={caliber.mm}>
                                                                                {caliber.mm}mm
                                                                            </option>
                                                                        ))}
                                                                </select>
                                                            </div>
                                                        )}

                                                        {/* Quantity Selector */}
                                                        <div className="flex flex-col">
                                                            <label className="text-xs font-bold text-gray-700 uppercase mb-2">
                                                                Quantity <span className="text-red-500">*</span>
                                                            </label>
                                                            <select
                                                                value={variantQuantity}
                                                                onChange={(e) => {
                                                                    const q = Math.max(1, parseInt(e.target.value, 10) || 1)
                                                                    variantQuantityRef.current = q
                                                                    setVariantQuantity(q)
                                                                }}
                                                                disabled={!selectedSizeVolume}
                                                                className={`w-full px-4 py-3 rounded-lg border-2 border-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-200 outline-none transition-all bg-white text-gray-900 font-medium ${!selectedSizeVolume ? 'bg-gray-100 cursor-not-allowed opacity-60' : ''}`}
                                                                required
                                                            >
                                                                {selectedSizeVolumeVariant ? (
                                                                    Array.from({ length: Math.min(selectedSizeVolumeVariant.stock_quantity || 10, 10) }, (_, i) => i + 1).map((num) => (
                                                                        <option key={num} value={num}>
                                                                            {num}
                                                                        </option>
                                                                    ))
                                                                ) : (
                                                                    <option value="1">1</option>
                                                                )}
                                                            </select>
                                                            {!selectedSizeVolume && (
                                                                <p className="text-xs text-gray-500 mt-1">Please select Capacity first</p>
                                                            )}
                                                        </div>
                                                    </div>

                                                    {/* Selected Variant Details */}
                                                    {selectedSizeVolumeVariant && (
                                                        <div className="pt-4 border-t border-blue-200">
                                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                                {/* Stock Quantity Display */}
                                                                <div className="flex flex-col justify-end">
                                                                    <span className="text-xs font-bold text-gray-500 uppercase mb-1">Available Stock</span>
                                                                    <span className={`font-semibold text-lg ${selectedSizeVolumeVariant.stock_quantity > 0 ? 'text-green-600' : 'text-red-600'}`}>
                                                                        {selectedSizeVolumeVariant.stock_quantity > 0 ? selectedSizeVolumeVariant.stock_quantity : 'Out of Stock'}
                                                                    </span>
                                                                </div>

                                                                {/* Expiry Date Display (if available) */}
                                                                {selectedSizeVolumeVariant.expiry_date && (
                                                                    <div className="flex flex-col">
                                                                        <span className="text-xs font-bold text-gray-500 uppercase mb-1">Expiry Date</span>
                                                                        <span className="text-gray-900 font-semibold text-lg">
                                                                            {new Date(selectedSizeVolumeVariant.expiry_date).toLocaleDateString('en-US', {
                                                                                year: 'numeric',
                                                                                month: 'long',
                                                                                day: 'numeric'
                                                                            })}
                                                                        </span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            )
                                        }

                                        // Legacy: Show dropdown form for products without variants
                                        return (
                                            <div className="mb-8 bg-blue-50 p-6 rounded-2xl border border-blue-100 shadow-sm">
                                                <h2 className="text-lg font-bold text-gray-900 mb-4 border-b border-blue-200 pb-2">
                                                    Select Options
                                                </h2>
                                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                    {/* Size/Volume Dropdown */}
                                                    {eyeHygieneOptions.size_volume.length > 0 ? (
                                                        <div className="flex flex-col">
                                                            <label className="text-xs font-bold text-gray-700 uppercase mb-2">
                                                                Size / Volume <span className="text-red-500">*</span>
                                                            </label>
                                                            <select
                                                                value={eyeHygieneFormData.size_volume}
                                                                onChange={(e) => setEyeHygieneFormData(prev => ({ ...prev, size_volume: e.target.value }))}
                                                                className="w-full px-4 py-3 rounded-lg border-2 border-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-200 outline-none transition-all bg-white text-gray-900 font-medium"
                                                                required
                                                            >
                                                                <option value="">Select Size/Volume</option>
                                                                {eyeHygieneOptions.size_volume.map((option) => (
                                                                    <option key={option} value={option}>
                                                                        {option}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    ) : null}

                                                    {/* Pack Type Dropdown */}
                                                    {eyeHygieneOptions.pack_type.length > 0 ? (
                                                        <div className="flex flex-col">
                                                            <label className="text-xs font-bold text-gray-700 uppercase mb-2">
                                                                Pack Type <span className="text-red-500">*</span>
                                                            </label>
                                                            <select
                                                                value={eyeHygieneFormData.pack_type}
                                                                onChange={(e) => setEyeHygieneFormData(prev => ({ ...prev, pack_type: e.target.value }))}
                                                                className="w-full px-4 py-3 rounded-lg border-2 border-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-200 outline-none transition-all bg-white text-gray-900 font-medium"
                                                                required
                                                            >
                                                                <option value="">Select Pack Type</option>
                                                                {eyeHygieneOptions.pack_type.map((option) => (
                                                                    <option key={option} value={option}>
                                                                        {option}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    ) : null}

                                                    {/* Quantity Input - Always show for Eye Hygiene products */}
                                                    <div className="flex flex-col">
                                                        <label className="text-xs font-bold text-gray-700 uppercase mb-2">
                                                            Quantity <span className="text-red-500">*</span>
                                                        </label>
                                                        <input
                                                            type="number"
                                                            min="1"
                                                            max={product.stock_quantity || 999}
                                                            value={eyeHygieneFormData.quantity}
                                                            onChange={(e) => setEyeHygieneFormData(prev => ({ ...prev, quantity: parseInt(e.target.value) || 1 }))}
                                                            className="w-full px-4 py-3 rounded-lg border-2 border-gray-300 focus:border-blue-500 focus:ring-2 focus:ring-blue-200 outline-none transition-all bg-white text-gray-900 font-medium"
                                                            required
                                                        />
                                                    </div>

                                                    {/* Stock Quantity Display */}
                                                    {product.stock_quantity !== undefined && product.stock_quantity !== null && (
                                                        <div className="flex flex-col justify-end">
                                                            <span className="text-xs font-bold text-gray-500 uppercase mb-1">Available Stock</span>
                                                            <span className={`font-semibold text-lg ${product.stock_quantity > 0 ? 'text-green-600' : 'text-red-600'}`}>
                                                                {product.stock_quantity > 0 ? product.stock_quantity : 'Out of Stock'}
                                                            </span>
                                                        </div>
                                                    )}

                                                    {/* Expiry Date Display (if available) */}
                                                    {(product as any).expiry_date && (
                                                        <div className="flex flex-col">
                                                            <span className="text-xs font-bold text-gray-500 uppercase mb-1">Expiry Date</span>
                                                            <span className="text-gray-900 font-semibold text-lg">
                                                                {new Date((product as any).expiry_date).toLocaleDateString('en-US', {
                                                                    year: 'numeric',
                                                                    month: 'long',
                                                                    day: 'numeric'
                                                                })}
                                                            </span>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        )
                                    })()}

                                    {/* Product Details Grid (for non-Eye Hygiene products or additional details) */}
                                    {(() => {
                                        const p = product as any
                                        const hasAdditionalAttrs = p.color || p.frame_color || p.size || p.bridge || p.temples || p.clip || p.lens_color || p.lensColor ||
                                                                  p.lens_type || productBrandEyebrow ||
                                                                  (p.frameSizes && p.frameSizes.length > 0) || (p.color_images && p.color_images.length > 0) || (p.colors && p.colors.length > 0)
                                        return (!isEyeHygiene || (product.frame_shape || product.frame_material || hasAdditionalAttrs))
                                    })() && (
                                        <div className="mb-8 grid grid-cols-2 gap-y-4 gap-x-8 bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
                                            {(() => {
                                                // Exact layout (2 cols): Brand | Lens Type, Frame Shape | Material, Gender | Color
                                                const pAny = product as any
                                                const brandLabel =
                                                    productBrandEyebrow ||
                                                    getShopProductBrandLabel(product) ||
                                                    (typeof pAny?.brand === 'string' ? pAny.brand : pAny?.brand?.name) ||
                                                    pAny?.brand_name ||
                                                    pAny?.brand_info?.name ||
                                                    pAny?.contact_lens_brand ||
                                                    ''
                                                const lensTypeRaw = pAny.lens_type || selectedLensType || ''
                                                const lensTypeLabel = lensTypeRaw
                                                    ? String(lensTypeRaw).replace(/_/g, ' ')
                                                    : ''
                                                const frameShapeLabel = product.frame_shape
                                                    ? String(product.frame_shape).replace(/_/g, ' ')
                                                    : ''
                                                const materialLabel = product.frame_material
                                                    ? String(product.frame_material)
                                                    : ''
                                                const genderLabel =
                                                    !isEyeHygiene && product.gender ? String(product.gender) : ''
                                                const colorLabel = selectedProductColorLabel || ''

                                                const specCell = (label: string, value: string, capitalize = true) => (
                                                    <div className="flex flex-col min-w-0">
                                                        <span className="text-xs font-bold text-gray-400 uppercase mb-1">
                                                            {label}
                                                        </span>
                                                        <span
                                                            className={`text-gray-700 font-semibold ${capitalize ? 'capitalize' : ''}`}
                                                        >
                                                            {value || '—'}
                                                        </span>
                                                    </div>
                                                )

                                                return (
                                                    <>
                                                        {specCell(t('shop.brand', 'Brand'), brandLabel, false)}
                                                        {specCell(t('shop.lensType', 'Lens Type'), lensTypeLabel)}
                                                        {specCell(t('shop.frameShape', 'Frame Shape'), frameShapeLabel)}
                                                        {specCell(t('shop.material', 'Material'), materialLabel)}
                                                        {specCell(t('shop.gender', 'Gender'), genderLabel)}
                                                        {specCell(t('shop.color', 'Color'), colorLabel)}
                                                    </>
                                                )
                                            })()}
                                        </div>
                                    )}

                                    {/* Actions */}
                                    <div className="space-y-4">
                                        {!isContactLens && !isEyeHygiene && lensColorOptions.length > 0 && (
                                            <div className="rounded-2xl border border-gray-200/90 bg-gradient-to-b from-white to-slate-50/80 p-4 shadow-sm sm:p-5">
                                                <p className="mb-3 text-xs font-bold uppercase tracking-[0.12em] text-slate-500">Lens color</p>
                                                <div className="flex flex-wrap gap-2">
                                                    {lensColorOptions.map((lensColor) => {
                                                        const isSelected = selectedLensColor.toLowerCase() === lensColor.toLowerCase()
                                                        return (
                                                            <button
                                                                key={lensColor}
                                                                type="button"
                                                                onClick={() => setSelectedLensColor(lensColor)}
                                                                className={`rounded-full border px-3.5 py-2 text-sm font-semibold transition-all ${
                                                                    isSelected
                                                                        ? 'border-blue-800 bg-blue-950 text-white shadow-md ring-2 ring-blue-950/20'
                                                                        : 'border-slate-200 bg-white text-slate-800 hover:border-blue-300 hover:shadow-sm'
                                                                }`}
                                                            >
                                                                {lensColor}
                                                            </button>
                                                        )
                                                    })}
                                                </div>
                                            </div>
                                        )}
                                        {/* For Eye Hygiene: Only show Add to Cart button */}
                                        <>
                                            {isEyeHygiene && !isAccessory ? (() => {
                                            const p = product as any

                                            // Check if product has variants - prioritize fetched variants, then check product object
                                            const variantsArray = fetchedVariants.length > 0
                                                ? fetchedVariants
                                                : (p.sizeVolumeVariants || p.size_volume_variants || [])
                                            const hasVariants = variantsArray && Array.isArray(variantsArray) && variantsArray.length > 0

                                            // Validation for variant-based or legacy form-based
                                            const isFormValid = hasVariants
                                                ? !!selectedSizeVolumeVariant &&
                                                  !isOutOfStock(selectedSizeVolumeVariant) &&
                                                  variantQuantity >= 1 &&
                                                  (selectedSizeVolumeVariant.stock_quantity <= 0 ||
                                                      variantQuantity <= selectedSizeVolumeVariant.stock_quantity)
                                                : (
                                                    (eyeHygieneOptions.size_volume.length === 0 || eyeHygieneFormData.size_volume) &&
                                                    (eyeHygieneOptions.pack_type.length === 0 || eyeHygieneFormData.pack_type) &&
                                                    eyeHygieneFormData.quantity >= 1
                                                )

                                            // Stock check for variant or product
                                            const variantOutOfStock = hasVariants && selectedSizeVolumeVariant
                                                ? isOutOfStock(selectedSizeVolumeVariant)
                                                : false

                                            const isDisabled = variantOutOfStock || isProductOutOfStock || !isFormValid

                                            return (
                                                <button
                                                    type="button"
                                                    onClick={(e) => {
                                                        e.preventDefault()
                                                        e.stopPropagation()
                                                        handleAddToCart()
                                                    }}
                                                    disabled={isDisabled}
                                                    className={`w-full px-8 py-4 rounded-xl font-bold text-lg transition-all duration-300 shadow-lg ${!isDisabled
                                                        ? 'bg-blue-950 text-white hover:bg-blue-900 hover:shadow-xl transform hover:-translate-y-1'
                                                        : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                                                        }`}
                                                >
                                                    {variantOutOfStock || isProductOutOfStock
                                                        ? 'Out of Stock'
                                                        : !isFormValid
                                                            ? (hasVariants ? 'Please Select a Size/Volume Option' : 'Please Select All Options')
                                                            : 'Add to Cart'}
                                                </button>
                                            )
                                        })() : (
                                            <>
                                                <div className="flex flex-col gap-3 sm:gap-4">
                                                    {isAccessory && !isProductOutOfStock && (
                                                        <div className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white px-4 py-3">
                                                            <span className="text-sm font-semibold text-slate-700">
                                                                {t('shop.quantity', 'Quantity')}
                                                            </span>
                                                            <div className="flex items-center border border-gray-300 rounded-lg">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setAccessoryQuantity((q) => Math.max(1, q - 1))}
                                                                    className="px-3 py-2 hover:bg-gray-100 transition-colors text-lg leading-none"
                                                                    aria-label="Decrease quantity"
                                                                >
                                                                    −
                                                                </button>
                                                                <span className="px-4 py-2 min-w-[3rem] text-center font-semibold tabular-nums">
                                                                    {accessoryQuantity}
                                                                </span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        const stockCap = Number(product.stock_quantity)
                                                                        setAccessoryQuantity((q) => {
                                                                            const next = q + 1
                                                                            if (Number.isFinite(stockCap) && stockCap > 0) return Math.min(next, stockCap)
                                                                            return next
                                                                        })
                                                                    }}
                                                                    className="px-3 py-2 hover:bg-gray-100 transition-colors text-lg leading-none"
                                                                    aria-label="Increase quantity"
                                                                >
                                                                    +
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}
                                                    {isProductOutOfStock && (
                                                        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
                                                            {t('shop.outOfStock', 'Out of Stock')} — {t('shop.notAvailableToOrder', 'This item is not available to order until stock is updated.')}
                                                        </div>
                                                    )}
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            e.preventDefault()
                                                            e.stopPropagation()
                                                            handleAddToCart()
                                                        }}
                                                        disabled={isProductOutOfStock}
                                                        className={`group relative w-full overflow-hidden rounded-2xl px-6 py-4 text-base font-semibold tracking-tight shadow-md transition-all duration-300 sm:py-[1.125rem] sm:text-lg ${
                                                            !isProductOutOfStock
                                                                ? 'bg-blue-950 text-white ring-1 ring-blue-950/10 hover:bg-blue-900 hover:shadow-lg active:scale-[0.99]'
                                                                : 'cursor-not-allowed bg-gray-200 text-gray-500'
                                                        }`}
                                                    >
                                                        <span className="relative z-10 flex items-center justify-center gap-2">
                                                            {!isProductOutOfStock && (
                                                                <svg className="h-5 w-5 shrink-0 opacity-90" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
                                                                </svg>
                                                            )}
                                                            {isProductOutOfStock ? t('shop.outOfStock', 'Out of Stock') : 'Add to cart'}
                                                        </span>
                                                    </button>

                                                    <a
                                                        href={`https://wa.me/39096131376?text=${encodeURIComponent(
                                                          [
                                                            `Hi! I'm interested in this product:`,
                                                            '',
                                                            `*${product.name || ""}*`,
                                                            `Price: € ${Number(displayPrice || product.price || 0).toFixed(2)}`,
                                                            '',
                                                            typeof window !== "undefined" ? window.location.href : "",
                                                          ].join('\n')
                                                        )}`}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        className="flex w-full items-center justify-center gap-2.5 rounded-2xl border border-emerald-200/80 bg-emerald-50/90 px-5 py-3.5 text-sm font-semibold text-emerald-900 transition-all duration-300 hover:border-emerald-300 hover:bg-emerald-100/90 sm:text-base"
                                                    >
                                                        <svg className="h-5 w-5 shrink-0 text-emerald-600" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
                                                            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
                                                        </svg>
                                                        <span>Ask on WhatsApp</span>
                                                    </a>
                                                </div>
                                            </>
                                        )}
                                        </>
                                    </div>

                                    {/* Description Section with Toggle Button */}
                                    {product.description && (
                                        <div className="mt-6">
                                            <button
                                                type="button"
                                                onClick={() => setShowDescription(!showDescription)}
                                                className="w-full flex items-center justify-between p-4 bg-white hover:bg-gray-50 rounded-xl border border-gray-200 transition-all duration-200"
                                            >
                                                <h2 className="text-lg font-bold text-gray-900">Description</h2>
                                                <span className="text-blue-950 font-semibold">
                                                    {showDescription ? 'Hide' : 'Show'}
                                                </span>
                                            </button>
                                            {showDescription && (
                                                <div className="mt-3 p-4 bg-white rounded-xl border border-gray-200">
                                                    <p className="text-gray-600 leading-relaxed text-lg">
                                                        {product.description}
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                            </>
                        )}
                </div>
                
            </section>

            {/* Product Specifications for Contact Lenses */}
            {isContactLens && (
                <section className="py-12 md:py-16 bg-gray-50 px-4 sm:px-6">
                    <div className="w-[90%] mx-auto max-w-7xl">
                        <h2 className="text-3xl md:text-4xl font-bold text-gray-900 mb-8">{t('shop.productSpecifications')}</h2>
                        <div className="bg-white rounded-xl shadow-lg border border-gray-200 p-8">
                            {/* Product Description from Admin */}
                            {product.description && (
                                <div className="mb-8 pb-8 border-b border-gray-200">
                                    <button
                                        type="button"
                                        onClick={() => setShowSpecsDescription(!showSpecsDescription)}
                                        className="w-full flex items-center justify-between p-4 bg-white hover:bg-gray-50 rounded-xl border border-gray-200 transition-all duration-200 mb-3"
                                    >
                                        <h3 className="text-xl font-bold text-gray-900">Product Description</h3>
                                        <span className="text-blue-950 font-semibold">
                                            {showSpecsDescription ? 'Hide' : 'Show'}
                                        </span>
                                    </button>
                                    {showSpecsDescription && (
                                        <div className="mt-3 p-4 bg-white rounded-xl border border-gray-200">
                                            <div className="text-gray-700 leading-relaxed whitespace-pre-wrap">
                                                {product.description}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Product Specifications - Two Column Layout */}
                            <div className="space-y-0">
                                {(() => {
                                    const specs: Array<{ label: string; value: string | number | null | undefined; show?: boolean }> = []

                                    // Producer (contact_lens_brand or brand)
                                    if ((product as any).contact_lens_brand || product.brand) {
                                        specs.push({
                                            label: 'Producer',
                                            value: (product as any).contact_lens_brand || product.brand
                                        })
                                    }

                                    // Brand (if different from producer, or use brand field)
                                    if (product.brand && (product as any).contact_lens_brand !== product.brand) {
                                        specs.push({
                                            label: 'Brand',
                                            value: product.brand
                                        })
                                    }

                                    // Material
                                    if ((product as any).contact_lens_material) {
                                        specs.push({
                                            label: 'Material',
                                            value: (product as any).contact_lens_material
                                        })
                                    }

                                    // Product Type
                                    if ((product as any).contact_lens_type) {
                                        specs.push({
                                            label: 'Product Type',
                                            value: (product as any).contact_lens_type
                                        })
                                    }

                                    // Color (from color variants when configured, else static contact_lens_color)
                                    if ((product as any).colors && Array.isArray((product as any).colors) && (product as any).colors.length > 0 && selectedProductColorLabel) {
                                        specs.push({
                                            label: 'Color',
                                            value: selectedProductColorLabel
                                        })
                                    } else if ((product as any).contact_lens_color) {
                                        specs.push({
                                            label: 'Color',
                                            value: (product as any).contact_lens_color
                                        })
                                    }

                                    // Replacement Frequency
                                    if ((product as any).replacement_frequency) {
                                        specs.push({
                                            label: 'Replacement Frequency',
                                            value: (product as any).replacement_frequency
                                        })
                                    }

                                    // Water Content
                                    if ((product as any).water_content !== undefined && (product as any).water_content !== null) {
                                        specs.push({
                                            label: 'Water Content',
                                            value: typeof (product as any).water_content === 'number'
                                                ? `${(product as any).water_content}%`
                                                : (product as any).water_content
                                        })
                                    }

                                    // Powers Range
                                    if ((product as any).powers_range) {
                                        const powersValue = typeof (product as any).powers_range === 'object'
                                            ? JSON.stringify((product as any).powers_range)
                                            : (product as any).powers_range
                                        specs.push({
                                            label: 'Powers',
                                            value: powersValue
                                        })
                                    }

                                    // Sleeping with Lenses - HIDDEN
                                    // Medical Device - HIDDEN
                                    // UV Filter - HIDDEN

                                    if (specs.length === 0) return null

                                    // Split specs into two columns
                                    const leftColumn = specs.filter((_, index) => index % 2 === 0)
                                    const rightColumn = specs.filter((_, index) => index % 2 === 1)

                                    return (
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-0">
                                            {/* Left Column */}
                                            <div className="space-y-0 pr-4 md:pr-8">
                                                {leftColumn.map((spec, index) => (
                                                    <div
                                                        key={index}
                                                        className={`flex items-center justify-between py-3 ${index < leftColumn.length - 1 ? 'border-b border-gray-100' : ''}`}
                                                    >
                                                        <span className="font-semibold text-gray-700">{spec.label}:</span>
                                                        <span className="text-gray-900 font-medium text-right ml-4">{spec.value || '-'}</span>
                                                    </div>
                                                ))}
                                            </div>

                                            {/* Right Column */}
                                            <div className="space-y-0 pl-4 md:pl-8">
                                                {rightColumn.map((spec, index) => (
                                                    <div
                                                        key={index}
                                                        className={`flex items-center justify-between py-3 ${index < rightColumn.length - 1 ? 'border-b border-gray-100' : ''}`}
                                                    >
                                                        <span className="font-semibold text-gray-700">{spec.label}:</span>
                                                        <span className="text-gray-900 font-medium text-right ml-4">{spec.value || '-'}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )
                                })()}
                            </div>
                        </div>
                    </div>
                </section>
            )}

            {/* Eye Hygiene Variants Section */}
            {productEyeHygieneVariants.length > 0 && (
                <section className="py-12 bg-gray-50">
                    <div className="max-w-7xl mx-auto px-4">
                        <div className="text-center mb-8">
                            <h2 className="text-2xl font-bold text-gray-900 mb-2">
                                {t('shop.completeEyeCare', 'Complete Your Eye Care Routine')}
                            </h2>
                            <p className="text-gray-600">
                                {t('shop.eyeHygieneDescription', 'Enhance your eye health with these complementary products')}
                            </p>
                        </div>
                        
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                            {productEyeHygieneVariants.map((variant: EyeHygieneVariant) => (
                                <div 
                                    key={variant.id}
                                    className="bg-white rounded-xl shadow-sm hover:shadow-lg transition-all duration-300 overflow-hidden group"
                                >
                                    {/* Variant Image */}
                                    <div className="aspect-square bg-gradient-to-br from-gray-50 to-gray-100 overflow-hidden">
                                        {variant.image_url ? (
                                            <img
                                                src={variant.image_url}
                                                alt={variant.name}
                                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                                onError={(e) => {
                                                    const target = e.target as HTMLImageElement
                                                    target.src = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzAwIiBoZWlnaHQ9IjMwMCIgdmlld0JveD0iMCAwIDMwMCAzMDAiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxyZWN0IHdpZHRoPSIzMDAiIGhlaWdodD0iMzAwIiBmaWxsPSIjRjNGNEY2Ii8+CjxwYXRoIGQ9Ik0xMjUgMTI1SDc1VjE3NUgxMjVWMTI1WiIgZmlsbD0iI0Q5RDlEOSIvPgo8cGF0aCBkPSJNMjI1IDEyNUgxNzVWMTc1SDIyNVYxMjVaIiBmaWxsPSIjRDlEOUQ5Ii8+CjxwYXRoIGQ9Ik0xMjUgMjI1SDc1VjI3NUgxMjVWMjI1WiIgZmlsbD0iI0Q5RDlEOSIvPgo8cGF0aCBkPSJNMjI1IDIyNUgxNzVWMjc1SDIyNVYyMjVaIiBmaWxsPSIjRDlEOUQ5Ii8+CjxwYXRoIGQ9Ik0xMDAgMTUwSDE1MFYxNzVIMTAwVjE1MFoiIGZpbGw9IiNBMkEyQTQiLz4KPHA+PC9wPgo8L3N2Zz4='
                                                }}
                                            />
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center text-gray-400">
                                                <svg className="w-16 h-16" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                                                </svg>
                                            </div>
                                        )}
                                    </div>
                                    
                                    {/* Variant Info */}
                                    <div className="p-4">
                                        <h3 className="font-semibold text-gray-900 mb-2 line-clamp-2">
                                            {variant.name}
                                        </h3>
                                        
                                        {variant.description && (
                                            <p className="text-sm text-gray-600 mb-3 line-clamp-2">
                                                {variant.description}
                                            </p>
                                        )}
                                        
                                        {/* Eye Hygiene Details */}
                                        <div className="space-y-1 mb-3 text-xs">
                                            {variant.size_volume && (
                                                <div className="flex justify-between">
                                                    <span className="text-gray-600">Size:</span>
                                                    <span className="font-medium text-gray-900">{variant.size_volume}</span>
                                                </div>
                                            )}
                                            {variant.pack_type && (
                                                <div className="flex justify-between">
                                                    <span className="text-gray-600">Pack:</span>
                                                    <span className="font-medium text-gray-900">{variant.pack_type}</span>
                                                </div>
                                            )}
                                            {variant.expiry_date && (
                                                <div className="flex justify-between">
                                                    <span className="text-gray-600">Expires:</span>
                                                    <span className="font-medium text-gray-900">
                                                        {new Date(variant.expiry_date).toLocaleDateString()}
                                                    </span>
                                                </div>
                                            )}
                                            <div className="flex justify-between">
                                                <span className="text-gray-600">Stock:</span>
                                                <span className={`font-medium ${
                                                    variant.stock_quantity > 0 ? 'text-green-600' : 'text-red-600'
                                                }`}>
                                                    {variant.stock_quantity} available
                                                </span>
                                            </div>
                                        </div>
                                        
                                        {/* Price and Add to Cart */}
                                        <div className="flex items-center justify-between mb-3">
                                            <div>
                                                {variant.compare_at_price && variant.compare_at_price > variant.price ? (
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-lg font-bold text-gray-900">
                                                            €{variant.price.toFixed(2)}
                                                        </span>
                                                        <span className="text-sm text-gray-400 line-through">
                                                            €{variant.compare_at_price.toFixed(2)}
                                                        </span>
                                                    </div>
                                                ) : (
                                                    <span className="text-lg font-bold text-gray-900">
                                                        €{variant.price.toFixed(2)}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        
                                        <button
                                            onClick={() => {
                                                // Add variant to cart
                                                const cartProduct: CartProduct = {
                                                    id: product?.id || 0,
                                                    name: variant.name,
                                                    brand: getShopProductBrandLabel(product) || '',
                                                    category: 'eye-hygiene',
                                                    price: variant.price,
                                                    image: variant.image_url || getProductImageUrl(product),
                                                    description: variant.description || '',
                                                    inStock: variant.stock_quantity > 0,
                                                    rating: product?.rating ? Number(product.rating) : undefined,
                                                    type: 'eye_hygiene_variant',
                                                    customization: {
                                                        variant_id: variant.id,
                                                        size_volume: variant.size_volume,
                                                        pack_type: variant.pack_type || undefined
                                                    }
                                                }
                                                addToCart(cartProduct as unknown as CartProduct)
                                            }}
                                            disabled={variant.stock_quantity <= 0}
                                            className={`w-full py-2 px-4 rounded-lg font-semibold text-sm transition-all duration-200 ${
                                                variant.stock_quantity <= 0
                                                    ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                                                    : 'bg-green-600 text-white hover:bg-green-700 transform hover:scale-105'
                                            }`}
                                        >
                                            {variant.stock_quantity <= 0 ? 'Out of Stock' : 'Add to Cart'}
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </section>
            )}

            {/* Related Products */}
            {relatedProducts.length > 0 && (
                <section className="py-12 md:py-16 bg-gray-50 px-4 sm:px-6">
                    <div className="w-[90%] mx-auto max-w-7xl">
                        <div className="flex items-center justify-between mb-8">
                            <h2 className="text-2xl md:text-3xl font-bold text-gray-900">
                                {isEyeHygiene ? 'More Eye Hygiene Products' : 'Related Products'}
                            </h2>
                            {isEyeHygiene && (
                                <Link
                                    to="/shop?category=eye-hygiene"
                                    className="text-blue-600 hover:text-blue-800 font-semibold text-sm md:text-base transition-colors"
                                >
                                    View All Eye Hygiene →
                                </Link>
                            )}
                        </div>
                        <div className={`grid grid-cols-1 sm:grid-cols-2 ${isEyeHygiene ? 'lg:grid-cols-4 xl:grid-cols-4' : 'lg:grid-cols-4'} gap-6`}>
                            {relatedProducts.map((relatedProduct) => (
                                <ProductCard key={relatedProduct.id} product={relatedProduct} />
                            ))}
                        </div>
                    </div>
                </section>
            )}

            <Footer />

            {/* Checkout Modal - Only for non-contact lens and non-eye hygiene products */}
            {showCheckout && product && !isContactLens && !isEyeHygiene && (product as any).product_type !== 'accessory' && (
                <ProductCheckout
                    product={product}
                    onClose={() => {
                        // Navigate back to the product page without query params
                        navigate(location.pathname)
                    }}
                    initialSelectedColor={selectedColor || undefined}
                    initialSelectedImageIndex={selectedImageIndex}
                    initialSelectedCaliber={selectedCaliber}
                    categoryContext={{
                        category: product.category ? {
                            id: product.category.id || 0,
                            name: product.category.name || '',
                            slug: product.category.slug || ''
                        } : null,
                        subcategory: (product as any).subCategory ? {
                            id: (product as any).subCategory.id || 0,
                            name: (product as any).subCategory.name || '',
                            slug: (product as any).subCategory.slug || ''
                        } : null,
                        subSubcategory: (product as any).subSubcategory ? {
                            id: (product as any).subSubcategory.id || 0,
                            name: (product as any).subSubcategory.name || '',
                            slug: (product as any).subSubcategory.slug || ''
                        } : null
                    }}
                />
            )}


            {/* Virtual Try-On Modal */}
            <VirtualTryOnModal
                open={showTryOn}
                onClose={() => setShowTryOn(false)}
                selectedProduct={product}
            />

            {showMeasurementGuide && (
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-3 sm:p-6"
                    role="dialog"
                    aria-modal="true"
                    aria-label={sizeGuide.title}
                    onMouseDown={() => setShowMeasurementGuide(false)}
                >
                    <div
                        className="relative max-h-[94vh] w-full max-w-5xl overflow-auto rounded-xl bg-white p-3 shadow-2xl sm:p-5"
                        onMouseDown={(event) => event.stopPropagation()}
                    >
                        <button
                            type="button"
                            onClick={() => setShowMeasurementGuide(false)}
                            className="absolute right-2 top-2 z-10 rounded-full bg-slate-900/80 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 sm:right-4 sm:top-4"
                            aria-label="Chiudi guida alle misure"
                        >
                            Chiudi
                        </button>
                        <img
                            src={sizeGuide.image}
                            alt={sizeGuide.alt}
                            className="h-auto max-h-[88vh] w-full object-contain"
                        />
                    </div>
                </div>
            )}
        </div>
    )
}

export default ProductDetail


